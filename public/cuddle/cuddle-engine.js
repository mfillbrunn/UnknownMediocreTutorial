// public/cuddle/cuddle-engine.js
// Pure client-side rules and persistence for the Cuddle single-player campaign.
(function () {
  "use strict";

  const VERSION = 1;
  const STORAGE_KEY = "vowelPlay.cuddle.v1";
  // Cumulative score gates for twelve SCORING rounds. Boss rounds sit between
  // chapters and are pass/fail, so they neither score nor need their own gate.
  // Rounds 5-7 are eased by 5 points and rounds 8-12 by 10, off the original
  // [25, 55, 85, 120, 160, 200, 220, 285, 350, 380, 450, 520] curve.
  const THRESHOLDS = Object.freeze([25, 55, 85, 120, 155, 195, 215, 275, 340, 370, 440, 510]);
  const MAX_GUESSES = 6;
  const BASE_HAND_SIZE = 5;
  const BASE_MULLIGANS = 2;
  const BASE_MULLIGAN_SIZE = 3;
  const ALWAYS_AVAILABLE_VOWELS = Object.freeze(["A", "E", "I", "O", "U"]);
  const VOWELS = new Set(ALWAYS_AVAILABLE_VOWELS);
  const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");

  // ------------------------------------------------------------------
  // Mask spans: WHICH of a row's five tiles an effect touches.
  //
  // Every feedback-altering effect -- a boss's, a mini challenge's, a
  // mandatory challenge's, a stacked ratchet's -- now works the same way:
  // it claims a span of tile positions and leaves the rest of the row
  // alone. Previously the "row-wide" ones (Count Only, Delayed Feedback,
  // Blue Mode, Fake Feedback) each blanked or recoloured all five tiles in
  // their own bespoke `case`, which made them far harsher than the
  // position-scoped ones and meant six subtly different implementations of
  // the same idea.
  //
  // A span is a pure function of the round and guess, never of the run's
  // random stream, so the UI can show the player which tiles are about to
  // be affected BEFORE they commit a word and get exactly the positions
  // the guess will really land on.
  // ------------------------------------------------------------------

  // How wide a row-wide effect's span is, by difficulty. Easy gets off
  // with two of the five tiles; medium and hard take three.
  const MASK_SPAN_BY_DIFFICULTY = Object.freeze({ easy: 2, medium: 3, hard: 3 });
  const DEFAULT_MASK_SPAN = 3;

  // Effects that were already position-scoped keep the width that IS their
  // gimmick -- Hide Feedback is "one position", Hidden Margins is "two",
  // One Little Lie is one false tile -- rather than being widened to the
  // difficulty span, which would only make them harsher. Hide Feedback and
  // Hidden Margins additionally hold their positions still for the whole
  // round; every other effect re-rolls its span each guess.
  // Fake Feedback and Arrow Signs were the hardest masks by far in testing
  // (lying colours and no colour at all on three tiles): they mark two.
  // Fast Lane (cuddle-new-badges.js): the stage's first 1-3 guesses are
  // free of every boss, challenge and curse effect, which all start that
  // many guesses later instead.
  function freeOpeners(game) {
    try {
      return Math.max(0, Math.floor(Number(window.CuddleNewBadges?.freeOpeners?.(game)) || 0));
    } catch (_error) {
      return 0;
    }
  }

  const FIXED_MASK_SPANS = Object.freeze({ hideFeedback: 1, hiddenMargins: 2, singleLie: 1, fakeFeedback: 2, arrowMode: 2 });
  const ROUND_STABLE_SPANS = new Set(["hideFeedback", "hiddenMargins"]);

  // Every effect that alters what a row's tiles show. Anything not listed
  // leaves feedback alone (Quick Mode, Short Hand, Steady Hand and the
  // trials constrain the round, not the colours).
  const MASK_SPAN_EFFECTS = new Set([
    "countOnly", "delayedFeedback", "hideFeedback",
    "hiddenMargins", "blueMode", "fakeFeedback", "singleLie", "arrowMode"
  ]);

  // FNV-1a. A hash, deliberately not this.random(): a span has to be
  // identical every time it is asked for -- once to preview the upcoming
  // row, again to score it -- and drawing from the run's random stream
  // would both differ per call and desync every later draw.
  function hashSeed(text) {
    let hash = 0x811c9dc5;
    const value = String(text);
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
  }

  // `width` distinct tile positions drawn from 0..4, seeded.
  function seededPositions(seed, width) {
    const pool = [0, 1, 2, 3, 4];
    const picked = [];
    let hash = hashSeed(seed);
    for (let step = 0; step < width && pool.length; step += 1) {
      hash = hashSeed(`${seed}|${step}|${hash}`);
      picked.push(pool.splice(hash % pool.length, 1)[0]);
    }
    return picked.sort((left, right) => left - right);
  }

  // Bosses whose constraint covers the entire round rather than a window of
  // the first `turns` guesses. Two shapes end up here for different reasons:
  // standing setups (Short Hand's smaller deck, Steady Hand's banned
  // mulligans, the trials' per-guess quests) that were never guess-scoped at
  // all, and masks whose own copy says "for the whole round" (Hide Feedback,
  // Hidden Margins) or "every guess" (Quick Mode). The second group carries a
  // nominal turns:6 that matches a default board only by coincidence, so
  // reading their window off `turns` stopped constraining the extra rows the
  // moment a run bought extra guesses. Exported so the row-icon renderer in
  // cuddle-rebalance-v5.js marks exactly the guesses the engine constrains.
  // Hide Feedback and Hidden Margins used to be here too, hiding their
  // tiles for the whole round while their boss card (cuddleV3BossDescription)
  // promised "during the first N guesses ... behave normally afterward".
  // They now keep to that window like the other masks -- Hidden Margins in
  // particular ended most runs as a whole-round first boss.
  const WHOLE_ROUND_BOSSES = new Set([
    "shortHand", "noMulligans", "questTrial", "presetWordsTrial", "quickMode"
  ]);

  // Quick Mode's clock per guess: 45 seconds on Hard, 60 otherwise.
  function quickModeSeconds(state) {
    const difficulty = String(state?.megaState?.difficulty || state?.mega?.difficulty || "");
    return difficulty === "hard" ? 45 : 60;
  }

  // Scoring. Greys are worth nothing (not a penalty), each unused guess on a
  // solve is worth a lot, and mulligans you never spent pay out at round end.
  const YELLOW_POINTS = 1;
  const GREEN_POINTS = 2;
  const EARLY_GUESS_POINTS = 5;
  // Unused mulligans were a fifth of every stage's points (whole-run
  // simulations): 1 each keeps the nudge without paying for doing nothing.
  const UNUSED_MULLIGAN_POINTS = 1;
  // A guess past the round's "quick solve" window (_solveGuessThreshold(),
  // 6/5/4 as boss gates clear) costs points (see _lateGuessPenalty): a
  // flat 7 each in world one, a flat 13 each in world two, and in world
  // three 20 for the first, then 24, then 28 for each later one --
  // separate from EARLY_GUESS_POINTS above, which only ever pays out on
  // the guesses a solve never needed. A late guess still scores like any
  // other; the penalty comes on top. (A third lower than the 10/20/30 it
  // was, when late guesses also earned nothing: solving in few guesses
  // outweighed the points and quests a longer stage could bring.)
  const LATE_GUESS_PENALTIES = [7, 13, 20];
  // No run culls more than this many letters in all (Pruning Shears, Cull
  // Letters, Deep Cull): past about 8, stages stop being a puzzle.
  const CULL_CAP = 8;
  // Deep Cull (legendary) takes this many letters at once.
  const DEEP_CULL_LETTERS = 3;
  // World three: 20, then 24, then 28 for every later late guess (it used
  // to climb by 7 without end, and a long stage there could net nothing).
  const LATE_GUESS_STEP_WORLD_THREE = 4;
  const LATE_GUESS_MAX_WORLD_THREE = 28;
  // Easy: a flat, gentler cost per late guess -- free in world one, then 3
  // and 7 points (no extra step in world three).
  const EASY_LATE_GUESS_PENALTIES = [0, 3, 7];
  // A flat bonus for solving within that same window at all, in addition
  // to the scaled-by-unused-guesses EARLY_GUESS_POINTS payout above.
  const EARLY_SOLVE_BONUS = 0;
  // Quests start at zero and are only worth anything once the Quest Value
  // reward (+5 a pick, stacking) or the Quest Head Start boss reward is taken.
  const QUEST_POINTS_PER_PICK = 15;
  // Quest Trial boss: missing the forced quest on a guess costs this many
  // points from the running total (never below zero).
  const QUEST_TRIAL_PENALTY = 5;

  // Bosses gate entry before rounds 3, 7, and 10, followed by a final boss.
  // They are pass/fail and grant
  // only the permanent boss reward shown on the choice card.
  const BOSS_BEFORE_ROUNDS = Object.freeze([3, 7, 10]);

  // Which guesses get a quest. Base: guesses 2 and 5 (then 8, 11, ... on a
  // long stage). Each Quest Cadence level adds one more guess that had
  // none -- level 1 adds guess 3, level 2 guess 1 -- so quests come more
  // often but there is only ever one at a time.
  // Quest Cadence (Surprise Assignment folded in): level 1 adds guess 3,
  // level 2 guess 1, level 3 guess 4.
  const QUEST_CADENCE_EXTRA_GUESSES = Object.freeze([3, 1, 4]);
  function isQuestGuess(guess, cadenceLevel) {
    const n = Math.floor(Number(guess) || 0);
    if (n < 1) return false;
    if ((n + 1) % 3 === 0) return true;
    const level = Math.max(0, Math.min(QUEST_CADENCE_EXTRA_GUESSES.length, Math.floor(Number(cadenceLevel) || 0)));
    return QUEST_CADENCE_EXTRA_GUESSES.slice(0, level).includes(n);
  }
  function questGuessList(cadenceLevel, upTo = 6) {
    const list = [];
    for (let n = 1; n <= upTo; n += 1) if (isQuestGuess(n, cadenceLevel)) list.push(n);
    return list;
  }

  const DEFAULT_UPGRADES = Object.freeze({
    startingHand: 0,
    extraMulligans: 0,
    mulliganSize: 0,
    yellowPoints: 0,
    earlyRoundPoint: 0,
    questRefreshes: 0,
    questCadence: 0,
    // Added by the Quest Value reward and the Quest Head Start boss reward.
    questPoints: 0,
    // Boss rewards.
    doubleMulligans: 0,
    freeVowelSweep: 0,
    questDoublePick: 0
  });

  function normalizeWords(words) {
    const seen = new Set();
    const normalized = [];
    (words || []).forEach(raw => {
      const word = String(raw || "").trim().toUpperCase();
      if (/^[A-Z]{5}$/.test(word) && !seen.has(word)) {
        seen.add(word);
        normalized.push(word);
      }
    });
    return normalized;
  }

  function shuffle(items, random = Math.random) {
    const copy = items.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function countLetters(text) {
    const counts = Object.create(null);
    String(text || "").split("").forEach(letter => {
      counts[letter] = (counts[letter] || 0) + 1;
    });
    return counts;
  }

  function glyphForLetter(value) {
    const glyph = String(value || "").toUpperCase();
    return glyph === "QU" ? "Q" : glyph;
  }

  function tokensForWord(word) {
    const normalized = String(word || "").toUpperCase();
    return /^[A-Z]+$/.test(normalized) ? normalized.split("") : null;
  }

  function evaluateFeedback(secret, guess) {
    // Reuse the app's universal scorer when it is available; keep a local
    // fallback so the new module remains testable in isolation.
    if (typeof window.scoreGuess === "function") {
      return window.scoreGuess(secret, guess).map(value => (
        value === "🟩" ? "green" : value === "🟨" ? "yellow" : "grey"
      ));
    }
    if (window.CuddleQuestBook?.evaluateFeedback) {
      return window.CuddleQuestBook.evaluateFeedback(secret, guess);
    }
    const result = Array(guess.length).fill("grey");
    const remaining = countLetters(secret);
    for (let i = 0; i < guess.length; i += 1) {
      if (guess[i] === secret[i]) {
        result[i] = "green";
        remaining[guess[i]] -= 1;
      }
    }
    for (let i = 0; i < guess.length; i += 1) {
      if (result[i] === "green") continue;
      if ((remaining[guess[i]] || 0) > 0) {
        result[i] = "yellow";
        remaining[guess[i]] -= 1;
      }
    }
    return result;
  }

  function unique(items) {
    return [...new Set(items)];
  }

  function safeStorage() {
    try {
      return window.localStorage || null;
    } catch {
      return null;
    }
  }

  class CuddleGame {
    // wordLists: { guesses, secrets } -- two different pools, same split the
    // main game already uses (server/wordlists/allowed_guesses_modern.txt vs.
    // allowed_secrets.txt, served as /api/allowed-guesses and
    // /api/allowed-secrets). guesses is the broad dictionary a submitted
    // word is checked against; secrets is the curated pool _pickSecret and
    // every "which words are still possible" query (getActiveWords,
    // getFeasibleWords, rare-letter/removal-candidate analysis, the Suggest
    // Guess reward) draws from. Every secrets word is already contained in
    // guesses (verified against the real lists), so a picked secret is
    // always itself a legal submission.
    constructor(wordLists, options = {
}) {
      const guesses = normalizeWords(wordLists?.guesses || []);
      const secrets = normalizeWords(wordLists?.secrets || []);
      this.secrets = secrets;
      this.guessSet = new Set(guesses);
      this.secretSet = new Set(secrets);
      this.random = typeof options.random === "function" ? options.random : Math.random;
      this.storage = options.storage === undefined ? safeStorage() : options.storage;
      this.state = null;
      if (this.secrets.length < 12) {
        throw new Error("Cuddle needs at least 12 five-letter secret words.");
      }
      if (!this.guessSet.size) {
        throw new Error("Cuddle needs a non-empty guess word list.");
      }
      /* CUDDLE_ECONOMY_V8_CONTEXT */
      window.__cuddleV8Contexts = window.__cuddleV8Contexts || [];
      if (!window.__cuddleV8Contexts.includes(this)) window.__cuddleV8Contexts.push(this);
    }

    static hasSavedRun(storage = safeStorage()) {
      try {
        return Boolean(storage?.getItem(STORAGE_KEY));
      } catch {
        return false;
      }
    }

    static clearSavedRun(storage = safeStorage()) {
      try {
        storage?.removeItem(STORAGE_KEY);
      } catch {
        // Storage is optional; gameplay still works for the current page session.
      }
    }

    static load(wordLists, options = {}) {
      const game = new CuddleGame(wordLists, options);
      let raw = null;
      try {
        raw = game.storage?.getItem(STORAGE_KEY) || null;
      } catch {
        raw = null;
      }
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.version !== VERSION || !parsed.runId) return null;
        game.state = parsed;
        game._hydrateState();
        if (!game._isStateUsable()) return null;
        return game;
      } catch {
        return null;
      }
    }

    _hydrateState() {
      const state = this.state;
      state.upgrades = { ...DEFAULT_UPGRADES, ...(state.upgrades || {}) };
      // The counted hand is now fixed at five. Keep the legacy field so older
      // saves remain readable, but an old starting-hand upgrade has no effect.
      state.upgrades.startingHand = 0;
      const normalizeCards = cards => (Array.isArray(cards) ? cards : [])
        .map(card => (card && typeof card === "object"
          ? { ...card, glyph: glyphForLetter(card.glyph) }
          : null))
        // Dead, lucky, idea, wave and Joker cards (cuddle-burdens.js) have no letter but must survive a reload.
        .filter(card => card && (/^[A-Z]$/.test(card.glyph) || card.dead === true || card.lucky === true
          || card.idea === true || card.wave === true || card.jokerTile === true));
      state.deck = normalizeCards(state.deck);
      state.discard = normalizeCards(state.discard);
      state.hand = normalizeCards(state.hand);
      state.history = Array.isArray(state.history) ? state.history : [];
      state.draft = [];
      state.usedSecrets = Array.isArray(state.usedSecrets) ? state.usedSecrets : [];
      state.removedLetters = Array.isArray(state.removedLetters) ? state.removedLetters : [];
      state.knownAbsent = Array.isArray(state.knownAbsent) ? state.knownAbsent : [];
      state.knownPresent = Array.isArray(state.knownPresent) ? state.knownPresent : [];
      state.infiniteGlyphs = unique([
        ...ALWAYS_AVAILABLE_VOWELS,
        ...(Array.isArray(state.infiniteGlyphs)
          ? state.infiniteGlyphs.map(glyphForLetter)
          : [])
      ]).sort();
      state.revealedPositions = Array.isArray(state.revealedPositions)
        ? state.revealedPositions.slice(0, 5)
        : Array(5).fill(null);
      while (state.revealedPositions.length < 5) state.revealedPositions.push(null);
      state.questRewardChoices = Array.isArray(state.questRewardChoices) ? state.questRewardChoices : [];
      // How many of the current questRewardChoices are still pickable --
      // normally 1, or 2 with Double Pick (a boss reward). Defaults to 1
      // rather than 0 so an old save mid-pick doesn't strand the player
      // with a reward screen that refuses every choice.
      state.questRewardPicksRemaining = Number.isFinite(state.questRewardPicksRemaining) && state.questRewardPicksRemaining > 0
        ? Math.floor(state.questRewardPicksRemaining)
        : 1;
      state.upgradeChoices = Array.isArray(state.upgradeChoices)
        ? state.upgradeChoices.filter(choice => choice?.id !== "startingHand" && choice?.id !== "exchangeReduction")
        : [];
      state.deferredRewards = Array.isArray(state.deferredRewards) ? state.deferredRewards : [];
      state.pendingPositionPeek = Boolean(state.pendingPositionPeek);
      state.pendingRewardEcho = Boolean(state.pendingRewardEcho);
      state.buffs = { greyShield: 0, ...(state.buffs || {}) };
      state.serial = Number.isFinite(state.serial) ? state.serial : 0;
      // Short Hand shortens this to 5 for its round -- a save reloaded
      // mid-round used to have this unconditionally reset back to 6 here,
      // silently undoing the boss's guess cap the moment the page reopened.
      state.maxGuesses = Number.isFinite(state.maxGuesses) && state.maxGuesses > 0
        ? state.maxGuesses
        : MAX_GUESSES;
      state.milestonesClaimed = Number.isFinite(state.milestonesClaimed) ? state.milestonesClaimed : 0;
      state.pendingMilestones = Number.isFinite(state.pendingMilestones) ? state.pendingMilestones : 0;
      state.boss = state.boss && typeof state.boss === "object" ? state.boss : null;
      state.bossOffer = Array.isArray(state.bossOffer) ? state.bossOffer : [];
      state.bossesCleared = Number.isFinite(state.bossesCleared) ? state.bossesCleared : 0;
      state.bossesSeen = Array.isArray(state.bossesSeen) ? state.bossesSeen : [];
      state.bossGatesDone = Array.isArray(state.bossGatesDone) ? state.bossGatesDone : [];
      state.lastClearedBossGate = state.lastClearedBossGate || null;
      state.unknownGlyphs = Array.isArray(state.unknownGlyphs) ? state.unknownGlyphs : [];

      // Migrate older saves by removing finite vowel copies, adding one free
      // unlimited card for every vowel, retaining positive unlimited letters,
      // and enforcing five counted consonant slots.
      this._syncInfiniteCards();
      this._trimHandToLimit();
      if (["playing", "questReward"].includes(state.status)
          && this.getCountedHandSize() < this.getHandLimit()) {
        this.drawToHandLimit();
      }
      // Only an empty offer is rebuilt: a short one is deliberate (Slim
      // Pickings shows 2), and rebuilding it on every reload handed out a
      // free refresh each time the player tabbed away and back.
      if (state.status === "upgrade" && !state.upgradeChoices.length) {
        state.upgradeChoices = this._generateUpgradeChoices();
      }
      delete state.feedbackBonusMilestones;
    }

    _isStateUsable() {
      const state = this.state;
      if (!state || state.round < 1 || state.round > THRESHOLDS.length) return false;
      if (!this._isKnownSecret(state.secret) && !["upgrade", "won", "lost"].includes(state.status)) return false;
      return true;
    }

    // A saved secret is fine if it's any legal word, not only one from the
    // ordinary answer pool: the Rare Word challenge draws its answer from
    // cuddle-rare-words.js, and checking the pool alone threw every run
    // saved during (or right after) one away as "No saved run".
    _isKnownSecret(secret) {
      const word = String(secret || "").toUpperCase();
      return this.secretSet.has(word) || this.guessSet.has(word)
        || (Array.isArray(window.CuddleRareWords) && window.CuddleRareWords.includes(word));
    }

    save() {
      if (!this.state) return;
      try {
        this.storage?.setItem(STORAGE_KEY, JSON.stringify(this.state));
      } catch {
        // Ignore quota/privacy errors. The active in-memory run remains playable.
      }
    }

    clearSave() {
      CuddleGame.clearSavedRun(this.storage);
    }

    getSnapshot() {
      return this.state ? JSON.parse(JSON.stringify(this.state)) : null;
    }

    startNew() {
      this.state = {
        version: VERSION,
        runId: `${Date.now()}-${Math.floor(this.random() * 1e9)}`,
        serial: 0,
        status: "playing",
        round: 1,
        score: 0,
        roundScore: 0,
        // Spendable Money, separate from the Points earned above (see
        // cuddle-points-money.js): Points come from ordinary play (tile
        // colors, quest bonuses, the solve-speed threshold below); Money
        // only from clearing a stage (flat) or a challenge (its own
        // reward), and it's the only thing shops/events actually charge.
        cuddleMoney: 0,
        secret: "",
        usedSecrets: [],
        removedLetters: [],
        deck: [],
        discard: [],
        hand: [],
        draft: [],
        history: [],
        guessesUsed: 0,
        maxGuesses: MAX_GUESSES,
        mulligansLeft: BASE_MULLIGANS,
        knownAbsent: [],
        knownPresent: [],
        infiniteGlyphs: [...ALWAYS_AVAILABLE_VOWELS],
        revealedPositions: Array(5).fill(null),
        activeQuest: null,
        questRewardChoices: [],
        questRewardPicksRemaining: 1,
        questRewardRefreshesLeft: 0,
        pendingRoundEnd: null,
        boss: null,
        bossOffer: [],
        bossesCleared: 0,
        bossesSeen: [],
        bossGatesDone: [],
        lastClearedBossGate: null,
        unknownGlyphs: [],
        upgradeChoices: [],
        upgradePhase: null,
        upgradeMilestone: null,
        pendingMilestones: 0,
        milestonesClaimed: 0,
        deferredRewards: [],
        pendingPositionPeek: false,
        pendingRewardEcho: false,
        upgrades: { ...DEFAULT_UPGRADES },
        buffs: { greyShield: 0 },
        lastMessage: "Welcome to Cuddle. Build a five-letter word from your hand.",
        lastRoundSummary: null,
        suggestedWord: null,
        failureReason: null
      };
      this._beginRound();
      this.save();
      return this.getSnapshot();
    }

    getTarget(round = this.state?.round || 1) {
      return THRESHOLDS[Math.max(0, Math.min(THRESHOLDS.length - 1, round - 1))];
    }

    getRulesSummary() {
      return {
        handSize: BASE_HAND_SIZE,
        freeVowels: ALWAYS_AVAILABLE_VOWELS.length,
        mulligans: this.getMulliganAllowance(),
        mulliganSize: this.getMulliganLimit(),
        // yellowPoints raises both colours (Richer Colours, Golden Value);
        // yellowOnlyPoints / greenOnlyPoints raise one (Greyscale, Colour Surge).
        yellowPoints: YELLOW_POINTS + this.state.upgrades.yellowPoints + (Number(this.state.upgrades.yellowOnlyPoints) || 0),
        greenPoints: GREEN_POINTS + this.state.upgrades.yellowPoints + (Number(this.state.upgrades.greenOnlyPoints) || 0),
        earlyPoint: EARLY_GUESS_POINTS + this.state.upgrades.earlyRoundPoint,
        mulliganPoints: UNUSED_MULLIGAN_POINTS,
        questPoints: Number(this.state.upgrades.questPoints) || 0,
        questCadence: Number(this.state.upgrades.questCadence) || 0,
        // The guesses (of the first six) that get a quest.
        questGuesses: questGuessList(this.state.upgrades.questCadence),
        questRefreshes: this.state.upgrades.questRefreshes
      };
    }

    // --- Boss rounds -------------------------------------------------------

    // How many mulligans a round starts with. Double Mulligans (a boss
    // reward) doubles whatever the base plus per-round upgrades come to.
    getMulliganAllowance() {
      // The difficulty's own starting mulligans (megaState.startMulligans)
      // are kept apart from Second Thoughts' count, so the badge isn't
      // half-owned from the first stage.
      const base = BASE_MULLIGANS + (Number(this.state?.upgrades?.extraMulligans) || 0)
        + (Number(this.state?.megaState?.startMulligans) || 0);
      return this.mulliganGain(base);
    }

    // Mulligans gained on top of the allowance -- the Cuddle Meter, Mulligan
    // tiles, shop supplies, combos -- go through here too, so Double
    // Mulligans stays a permanent x2 on every mulligan, not just the
    // stage's starting count.
    mulliganGain(count) {
      const amount = Math.max(0, Number(count) || 0);
      return (Number(this.state?.upgrades?.doubleMulligans) || 0) > 0 ? amount * 2 : amount;
    }

    isBossRound() {
      return Boolean(this.state?.boss);
    }

    // The boss that gates entry to `round`, if any. Bosses sit before the
    // rounds in BOSS_BEFORE_ROUNDS, and one final boss follows the last
    // scoring round.
    _bossGateFor(round) {
      if (BOSS_BEFORE_ROUNDS.includes(round)) return `before-${round}`;
      if (round > THRESHOLDS.length) return "final";
      return null;
    }

    // True while the constraint of the active boss is still in force. Bosses
    // in WHOLE_ROUND_BOSSES always return true.
    _bossActive() {
      const boss = this.state?.boss;
      if (!boss) return false;
      // A whole-round boss never "lifts" partway through the way a
      // `turns`-scoped constraint does, so its window isn't read off `turns`
      // at all. Hide Feedback and Hidden Margins nominally carry turns:6 and
      // so happened to cover a default six-guess board by coincidence -- but
      // a run carrying +1 guess every round (mega.extraGuesses) pushed the
      // board past that window and quietly stopped hiding anything on the
      // extra rows, while the row's power icon still promised it would.
      const delay = freeOpeners(this);
      if (this.state.guessesUsed < delay) return false;
      if (WHOLE_ROUND_BOSSES.has(boss.id)) return true;
      const turns = Number(boss.turns) || 0;
      return this.state.guessesUsed < turns + delay;
    }

    // The real guess cap for the CURRENT round -- ordinarily just
    // MAX_GUESSES, but Short Hand shortens it to five. Centralized so every
    // "out of guesses" check agrees with what the board actually shows
    // (state.maxGuesses), instead of some checks quietly assuming six.
    // How many guesses still earn the "solved it quickly" Points bonus
    // below -- separate from _effectiveMaxGuesses() above (which is about
    // challenges/rewards nudging the round's real guess allowance) and
    // never affected by them. Tightens as boss gates clear, the same way
    // cuddle-rebalance-v5.js's challengeTurnCap tiers a different number:
    // 6 guesses before the first boss, 5 after it, 4 after the second.
    _solveGuessThreshold() {
      const cleared = Array.isArray(this.state?.bossGatesDone)
        ? this.state.bossGatesDone.length
        : 0;
      if (cleared <= 0) return 6;
      if (cleared === 1) return 5;
      return 4;
    }

    // What guess number `guess` (1-based; the next guess by default) costs
    // for being past that window, by world (same gates). 0 inside it.
    _lateGuessPenalty(guess) {
      const number = Number.isFinite(Number(guess)) ? Number(guess) : (Number(this.state?.guessesUsed) || 0) + 1;
      const over = number - this._solveGuessThreshold();
      if (over <= 0) return 0;
      const cleared = Array.isArray(this.state?.bossGatesDone)
        ? this.state.bossGatesDone.length
        : 0;
      const world = Math.max(0, Math.min(LATE_GUESS_PENALTIES.length - 1, cleared));
      const difficulty = String(this.state?.megaState?.difficulty || this.state?.mega?.difficulty || "");
      if (difficulty === "easy") return EASY_LATE_GUESS_PENALTIES[world];
      const base = LATE_GUESS_PENALTIES[world];
      return world === LATE_GUESS_PENALTIES.length - 1
        ? Math.min(LATE_GUESS_MAX_WORLD_THREE, base + (over - 1) * LATE_GUESS_STEP_WORLD_THREE)
        : base;
    }

    // The guess count a stage must be solved within, or Infinity. Ordinary
    // stages have none (guessing past the quick-solve window only costs
    // points); a boss has its own cap; and a "strict" stage must be solved
    // inside the world's quick-solve window -- 6 guesses in world one, 5 in
    // world two, 4 in world three -- or the run is lost.
    _hardGuessLimit() {
      if (this.isBossRound()) return this._effectiveMaxGuesses();
      if (this.state?.strictGuessLimit) return this._solveGuessThreshold();
      return Infinity;
    }

    // Makes this stage strict (see _hardGuessLimit). Replaces the old
    // "one row shorter" effects, which on a normal stage only hid a row --
    // a normal stage has no guess cap, so they never actually limited
    // anything.
    _applyStrictGuessLimit() {
      if (!this.state || this.isBossRound()) return;
      this.state.strictGuessLimit = true;
      this.state.maxGuesses = this._solveGuessThreshold();
    }

    _effectiveMaxGuesses() {
      const value = Number(this.state?.maxGuesses);
      return Number.isFinite(value) && value > 0 ? value : MAX_GUESSES;
    }

    // How many of the five tiles this run's row-wide effects claim.
    maskSpanWidth() {
      const difficulty = String(this.state?.megaState?.difficulty || this.state?.mega?.difficulty || "");
      return MASK_SPAN_BY_DIFFICULTY[difficulty] || DEFAULT_MASK_SPAN;
    }

    // Which tile positions `effectId` touches on the given guess (0-based).
    // Returns [] for anything that isn't a feedback effect, so callers can
    // treat "no span" and "not a masking power" as the same thing.
    maskSpanFor(effectId, guessIndex) {
      const id = String(effectId || "");
      if (!MASK_SPAN_EFFECTS.has(id)) return [];

      const boss = this.state?.boss || {};
      const inRange = index => Number.isInteger(index) && index >= 0 && index < 5;

      // Hide Feedback and Hidden Margins pick their positions once, up
      // front (chooseBoss, the ratchet roll, or a synthetic challenge
      // boss), so honour whatever was stored rather than re-deriving it.
      if (id === "hideFeedback" && inRange(Number(boss.hiddenIndex))) {
        return [Number(boss.hiddenIndex)];
      }
      if (id === "hiddenMargins" && Array.isArray(boss.hiddenIndices)) {
        const stored = boss.hiddenIndices.map(Number).filter(inRange);
        if (stored.length) return [...new Set(stored)].sort((a, b) => a - b);
      }

      const width = FIXED_MASK_SPANS[id] || this.maskSpanWidth();
      const state = this.state || {};
      const base = `${window.CuddleSeed ? window.CuddleSeed.text(state) : (state.runId || "run")}|${state.round || 0}|${state.secret || ""}|${id}`;
      // Round-stable effects deliberately leave the guess out of the seed,
      // so the same positions stay hidden all round.
      const seed = ROUND_STABLE_SPANS.has(id)
        ? base
        : `${base}|${Math.max(0, Number(guessIndex) || 0)}`;
      return seededPositions(seed, width);
    }

    // The effect and tile positions that will alter the NEXT guess, for the
    // board to show before the player commits a word. Null when this guess
    // is unaffected.
    maskSpanPreview() {
      const boss = this.state?.boss;
      if (!boss || !this._bossActive()) return null;
      const indices = this.maskSpanFor(boss.id, Number(this.state.guessesUsed) || 0);
      if (!indices.length) return null;
      return {
        effectId: String(boss.id),
        title: boss.title || "",
        icon: boss.icon || "",
        indices
      };
    }

    // Turns the true feedback into what the board is allowed to show, plus
    // what the player is allowed to LEARN from it. Anything masked reads as
    // "unknown" and teaches nothing -- otherwise the hand cards would quietly
    // reveal exactly what the board is hiding.
    //
    // Every effect below alters only the tiles in its span (maskSpanFor) and
    // leaves the rest of the row telling the truth, so what the board marked
    // as at-risk before the guess is exactly what comes back altered.
    _applyBossFeedback(word, feedback) {
      const boss = this.state.boss;
      const untouched = () => ({ shown: feedback.slice(), learn: feedback.slice(), counts: null, indices: [] });
      if (!boss || !this._bossActive()) return untouched();

      const id = String(boss.id || "");
      const indices = this.maskSpanFor(id, Number(this.state.guessesUsed) || 0);
      if (!indices.length) return untouched();

      const shown = feedback.slice();
      const learn = feedback.slice();
      const result = { shown, learn, counts: null, indices };

      switch (id) {
        case "countOnly":
          // Inside the span you learn the totals, never the positions --
          // and the totals describe the masked tiles alone, since the rest
          // of the row already shows its real colours.
          result.counts = {
            green: indices.filter(index => feedback[index] === "green").length,
            yellow: indices.filter(index => feedback[index] === "yellow").length
          };
          indices.forEach(index => { shown[index] = "unknown"; learn[index] = "unknown"; });
          break;

        case "delayedFeedback":
          // Withheld now, released when the delay expires.
          indices.forEach(index => { shown[index] = "unknown"; learn[index] = "unknown"; });
          result.deferred = true;
          break;

        case "hideFeedback":
        case "hiddenMargins":
          // Masked for the whole round -- these never come back.
          indices.forEach(index => { shown[index] = "unknown"; learn[index] = "unknown"; });
          break;

        case "blueMode":
          // Green and yellow are indistinguishable: you learn the letter is
          // in the answer, but not whether it is in the right place, so the
          // position is never confirmed.
          indices.forEach(index => {
            if (feedback[index] === "grey") return;
            shown[index] = "blue";
            learn[index] = "yellow";
          });
          break;

        case "arrowMode": {
          // No colour at all on the marked tiles: an arrow says whether the
          // answer's letter in that spot comes earlier or later in the
          // alphabet, and a dash that it matches -- the one thing learned.
          const secret = String(this.state.secret || "").toUpperCase();
          const guess = String(word || "").toUpperCase();
          result.arrows = indices.map(index => ({
            index,
            dir: secret[index] === guess[index] ? "G" : secret[index] < guess[index] ? "L" : "R"
          }));
          indices.forEach(index => {
            shown[index] = "unknown";
            learn[index] = feedback[index] === "green" ? "green" : "unknown";
          });
          break;
        }

        case "fakeFeedback":
        case "singleLie": {
          // The colours in the span lie, so they teach nothing. Picking
          // independently of the truth would let a "lie" land on the real
          // colour by chance about a third of the time -- pick only from the
          // two colours that are NOT the true one, so it is always wrong.
          indices.forEach(index => {
            const options = ["green", "yellow", "grey"].filter(colour => colour !== feedback[index]);
            shown[index] = options[Math.floor(this.random() * options.length)];
            learn[index] = "unknown";
          });
          result.fake = true;
          break;
        }

        default:
          return untouched();
      }

      return result;
    }

    // Letters played into a masked guess go to the "unknown pile": still
    // usable, but drawn with a question mark because their real status is
    // being withheld. Only the letters actually sitting on masked tiles --
    // the rest of the row got real feedback and has nothing to withhold.
    _markUnknownGlyphs(word, indices) {
      const unknown = new Set(this.state.unknownGlyphs || []);
      const letters = String(word || "").split("");
      const targets = Array.isArray(indices) && indices.length
        ? indices.map(index => letters[index])
        : letters;
      targets.forEach(letter => { if (letter) unknown.add(glyphForLetter(letter)); });
      this.state.unknownGlyphs = [...unknown].sort();
    }

    // Delayed Feedback runs one guess behind: a row's withheld tiles land
    // when the NEXT guess is submitted, so every affected row is revealed
    // one late -- including the last one, whether or not the power is
    // still running. Only the newest row stays withheld.
    _releaseDeferredFeedback() {
      const history = this.state.history || [];
      let released = 0;
      history.forEach((entry, index) => {
        if (!entry?.deferred || index >= history.length - 1) return;
        entry.deferred = false;
        entry.shownFeedback = entry.feedback.slice();
        this._updateKnowledge(entry.word, entry.feedback);
        released += 1;
      });
      if (released) {
        // Letters still sitting on a withheld tile keep their question mark.
        const stillMasked = new Set();
        history.forEach(entry => {
          const shown = entry?.shownFeedback || [];
          String(entry?.word || "").split("").forEach((letter, index) => {
            if (shown[index] === "unknown") stillMasked.add(glyphForLetter(letter));
          });
        });
        this.state.unknownGlyphs = (this.state.unknownGlyphs || []).filter(glyph => stillMasked.has(glyph));
      }
      return released;
    }

    isGlyphUnknown(glyph) {
      return (this.state?.unknownGlyphs || []).includes(glyphForLetter(glyph));
    }

    // Blue Mode shows green and yellow alike as blue, so the only thing
    // the player was told about such a letter is "it is in the secret".
    // The hand card has to say exactly that much and no more -- drawn
    // blue like the board drew it, rather than claiming a yellow that
    // would quietly rule out the green it might really be. A later
    // unmasked guess on the same letter settles it and this goes false.
    // Shown blue somewhere, and never shown green: a blue could be a green,
    // so a yellow elsewhere doesn't settle it -- only a green does.
    isGlyphBlue(glyph) {
      const letter = glyphForLetter(glyph);
      if ((this.state?.revealedPositions || []).includes(letter)) return false;
      let sawBlue = false;
      for (const entry of this.state?.history || []) {
        if (entry?.fakeFeedback) continue;
        const word = String(entry?.word || "");
        const shown = Array.isArray(entry?.shownFeedback) ? entry.shownFeedback : entry?.feedback || [];
        for (let index = 0; index < word.length; index += 1) {
          if (word[index] !== letter) continue;
          if (shown[index] === "green") return false;
          if (shown[index] === "blue") sawBlue = true;
        }
      }
      return sawBlue;
    }

    _nextId(prefix = "card") {
      this.state.serial += 1;
      return `${prefix}-${this.state.serial}`;
    }

    _newCard(glyph, source = "deck") {
      return { id: this._nextId(source), glyph, source };
    }

    getHandLimit() {
      return BASE_HAND_SIZE;
    }

    isVowelGlyph(glyph) {
      return VOWELS.has(String(glyph || ""));
    }

    cardCountsTowardHandLimit(card) {
      if (!card || this.isVowelGlyph(card.glyph)) return false;
      // Extra Letters cards are a deliberate one-turn bonus on top of the
      // counted hand -- counting them would just push other cards out.
      if (card.source === "extra") return false;
      // A glyph confirmed green or yellow is converted to a single permanent
      // "infinite" card by _syncInfiniteCards -- reuse that same flag here
      // instead of recomputing status, so this always agrees with the
      // reuse/discard logic (isInfiniteCard, toggleDraft, _discardCards)
      // no matter how many times the letter gets played in a guess.
      if (this.isInfiniteCard(card)) return false;
      const status = this.getCardKnowledgeStatus(card.glyph);
      return status !== "green" && status !== "yellow";
    }

    getCountedHandSize() {
      return (this.state?.hand || []).filter(card => this.cardCountsTowardHandLimit(card)).length;
    }

    isInfiniteGlyph(glyph) {
      return this.isVowelGlyph(glyph) || (
        Array.isArray(this.state?.infiniteGlyphs)
        && this.state.infiniteGlyphs.includes(glyph)
      );
    }

    isInfiniteCard(card) {
      return Boolean(card && card.source === "infinite");
    }

    _baseDeckGlyphs() {
      const removed = new Set(this.state.removedLetters);
      const glyphs = [];
      LETTERS.forEach(letter => {
        if (!VOWELS.has(letter) && !removed.has(letter)) glyphs.push(glyphForLetter(letter));
      });
      return glyphs;
    }

    _isVowelCard(cardOrGlyph) {
      const glyph = typeof cardOrGlyph === "string" ? cardOrGlyph : cardOrGlyph?.glyph;
      return this.isVowelGlyph(glyph);
    }

    _prepareInitialHand() {
      const cards = shuffle(this._baseDeckGlyphs(), this.random)
        .map(glyph => this._newCard(glyph, "deck"));
      const handSize = Math.min(this.getHandLimit(), cards.length);
      this.state.infiniteGlyphs = [...ALWAYS_AVAILABLE_VOWELS];
      this.state.hand = cards.slice(0, handSize);
      this.state.deck = cards.slice(handSize);
      this.state.discard = [];
      this._syncInfiniteCards();
    }

    _beginRound() {
      const state = this.state;
      state.status = "playing";
      state.roundScore = 0;
      state.secret = this._pickSecret();
      state.usedSecrets.push(state.secret);
      state.history = [];
      state.guessesUsed = 0;
      state.mulligansLeft = this.getMulliganAllowance();
      state.knownAbsent = [];
      state.knownPresent = [];
      state.unknownGlyphs = [];
      state.infiniteGlyphs = [...ALWAYS_AVAILABLE_VOWELS];
      state.revealedPositions = Array(5).fill(null);
      state.activeQuest = null;
      state.questRewardChoices = [];
      state.questRewardRefreshesLeft = 0;
      state.questRewardPicksRemaining = 1;
      state.pendingRoundEnd = null;
      state.upgradeChoices = [];
      state.upgradePhase = null;
      state.upgradeMilestone = null;
      state.draft = [];
      state.failureReason = null;
      state.suggestedWord = null;

      // Short Hand: ten random consonants (the secret's own letters are
      // always protected, or the round would be unwinnable) are pulled from
      // the deck for THIS round only, and the round itself ends after four
      // guesses instead of six. Reuses the same removedLetters gate Deep
      // Cull relies on, so canSubmit()/_baseDeckGlyphs() already treat these
      // exactly like a permanent removal for as long as they're in the set.
      state.maxGuesses = MAX_GUESSES;
      // Set by the stage effects that used to take a row away (Jackpot Run,
      // the Sprint challenge, an event's guess penalty) -- see
      // _applyStrictGuessLimit().
      state.strictGuessLimit = false;
      // Short Hand: one consonant fewer in the hand for the fight (two on Hard) (see
      // getHandLimitMega) and only five guesses (four lost 58% of fights). It used to pull ten
      // consonants that aren't in the answer out of the deck, which told
      // you ten letters for free and left a deck of mostly the answer's own
      // letters: in testing it made the fight easier than a plain stage.
      if (state.boss?.id === "shortHand") {
        state.boss.tempRemovedLetters = [];
        state.maxGuesses = 5;
      }
      // Steady Hand allows one mulligan in the opening guesses only (see
      // _steadyHandTurns and mulligan below); the rest of the fight plays
      // with the run's usual mulligans.

      this._prepareInitialHand();

      const deferred = state.deferredRewards.slice();
      state.deferredRewards = [];
      const messages = [];
      deferred.forEach(rewardId => {
        const message = this._applyRewardEffect(rewardId);
        if (message) messages.push(message);
      });

      // Position Peek, banked at Short Hand's boss-clear (see _clearBoss):
      // applying it right there would read the secret that was JUST solved
      // to beat the boss, where every position is already known -- worthless.
      // NOTE this deliberately does NOT reuse state.deferredRewards -- the
      // singleplayer rework (UMT_CUDDLE_SINGLEPLAYER_V2 below) repurposed
      // "rewards apply immediately" and now aggressively clears that array
      // on every hydrate/beginRound/chooseQuestReward specifically to
      // guarantee nothing is ever silently banked across a round boundary,
      // so anything pushed there before this point never survives to here.
      if (state.pendingPositionPeek) {
        state.pendingPositionPeek = false;
        const message = this._revealPositionPeek();
        if (message) messages.push(message);
      }

      // Free Vowel Sweep (boss reward): two random vowels are tested in every
      // position for free before the first guess, so its greens and greys are
      // already on the board without costing a turn.
      const sweep = this._applyFreeVowelSweep();

      state.lastMessage = messages.length
        ? `Banked quest rewards activated: ${messages.join(" ")}`
        : this.isBossRound()
          ? `Boss round: ${state.boss.title}. Beat it to continue -- no score needed.`
          : `Round ${state.round}: reach ${this.getTarget()} total points and solve the answer.`;
      if (sweep) state.lastMessage += ` ${sweep}`;
      this._ensureQuestForNextGuess();
    }

    // Free Vowel Sweep: pick a vowel and reveal, for free, whether it is in
    // the secret at all -- yellow (present, position unknown), not green.
    // It's a power the player gets automatically every round for nothing;
    // handing out an exact position for free trivializes hard mode, where
    // position information is the scarce resource. Compare _revealPositionPeek,
    // which stays green because it's spent from an earned charge or a quest
    // reward rather than given away for free at round start.
    // Two different vowels are tested.
    _applyFreeVowelSweep() {
      if (!(Number(this.state.upgrades.freeVowelSweep) > 0)) return "";
      const pool = ALWAYS_AVAILABLE_VOWELS.filter(
        vowel => !this.state.removedLetters.includes(vowel)
      );
      if (!pool.length) return "";
      const secret = String(this.state.secret || "");
      const lines = [];
      // Level 2 (taken twice): three vowels.
      const picks = Number(this.state.upgrades.freeVowelSweep) >= 2 ? 3 : 2;
      for (let pick = 0; pick < picks && pool.length; pick += 1) {
        const vowel = pool.splice(Math.floor(this.random() * pool.length), 1)[0];
        const present = secret.includes(vowel);
        if (present) {
          this.state.knownPresent = unique([...this.state.knownPresent, vowel]).sort();
          this.state.knownAbsent = this.state.knownAbsent.filter(letter => letter !== vowel);
        } else {
          this.state.knownAbsent = unique([...this.state.knownAbsent, vowel]).sort();
        }
        lines.push(present ? `${vowel} is in the answer (position unknown)` : `${vowel} is not in the answer`);
      }
      this._syncInfiniteCards();
      return `Free vowel sweep: ${lines.join("; ")}.`;
    }

    _pickSecret() {
      const active = this.getActiveWords();
      if (!active.length) throw new Error("No Cuddle secrets remain after letter removals.");
      const used = new Set(this.state.usedSecrets);
      const unused = active.filter(word => !used.has(word));
      const pool = unused.length ? unused : active;
      return pool[Math.floor(this.random() * pool.length)];
    }

    getActiveWords() {
      const removed = new Set(this.state?.removedLetters || []);
      if (!removed.size) return this.secrets.slice();
      return this.secrets.filter(word => ![...removed].some(letter => word.includes(letter)));
    }

    getHandCard(cardId) {
      return this.state.hand.find(card => card.id === cardId) || null;
    }

    getDraftCards() {
      return this.state.draft.map(id => this.getHandCard(id)).filter(Boolean);
    }

    // Reads state.draft directly (not getDraftCards(), which silently drops
    // gaps) so a position dropped via Drag Mode but not yet filled in
    // renders as a real space at that exact index -- the only way the
    // length-based checks below (and joker letter-position tracking, see
    // submitDraftMega) stay correct once the draft can have gaps in it.
    getDraftWord() {
      return this.state.draft.map(id => this.getHandCard(id)?.glyph || " ").join("");
    }

    getDraftLetters() {
      return this.getDraftWord().split("");
    }

    toggleDraft(cardId) {
      if (this.state.status !== "playing") return { ok: false, error: "The round is paused." };
      const card = this.getHandCard(cardId);
      if (!card) return { ok: false, error: "That card is no longer in your hand." };
      const index = this.state.draft.indexOf(cardId);
      if (!this.isInfiniteCard(card) && index >= 0) {
        this.state.draft.splice(index, 1);
        this.save();
        return { ok: true };
      }
      if (this.getDraftWord().length + card.glyph.length > 5) {
        return { ok: false, error: "That card would take the word past five letters." };
      }
      // Green and yellow cards can be selected repeatedly because their single
      // hand slot represents an unlimited supply for the rest of the round.
      this.state.draft.push(cardId);
      this.save();
      return { ok: true };
    }

    // Clears the draft card at `index` in place, leaving a gap there
    // (state.draft[index] = null) rather than shifting every later card
    // left -- tapping (or dragging) a tile off the row should only ever
    // affect that one tile, never move a card someone else already placed
    // by position. A trailing gap has nothing after it worth keeping, so
    // it's trimmed off the end, same as backspaceDraft.
    removeDraftAt(index) {
      if (!Number.isInteger(index) || index < 0 || index >= this.state.draft.length || !this.state.draft[index]) {
        return { ok: false, error: "That drafted card is no longer available." };
      }
      this.state.draft[index] = null;
      while (this.state.draft.length && this.state.draft[this.state.draft.length - 1] === null) {
        this.state.draft.pop();
      }
      this.save();
      return { ok: true };
    }

    // Drag Mode: places a hand card at a specific position in the draft.
    // If that tile is already filled, the card sitting there is swapped
    // back out to hand -- a direct replace, so dropping onto tile 3 only
    // ever changes tile 3. Dropping past the current end pads the tiles in
    // between with real gaps (null) rather than clamping to "wherever the
    // word currently ends" -- state.draft can hold up to 5 entries and any
    // of them may be null until every tile is actually filled; getDraftWord
    // renders each gap as a literal space and canSubmit refuses to submit
    // while any remain. Used when a card is dropped on a specific board
    // tile rather than tapped (tapping always fills the first open gap, or
    // appends if there is none -- see toggleDraftReusable).
    insertDraftCardAt(cardId, index) {
      if (this.state.status !== "playing") return { ok: false, error: "The round is paused." };
      const card = this.getHandCard(cardId);
      if (!card) return { ok: false, error: "That card is no longer in your hand." };
      if (!Number.isInteger(index) || index < 0 || index > 4) return { ok: false, error: "Invalid position." };
      if (index < this.state.draft.length) {
        if (this.state.draft[index] === cardId) return { ok: true };
        this.state.draft.splice(index, 1, cardId);
        this.save();
        return { ok: true };
      }
      while (this.state.draft.length < index) this.state.draft.push(null);
      this.state.draft[index] = cardId;
      this.save();
      return { ok: true };
    }

    // Drag Mode: swaps the draft cards at `from` and `to` -- only those
    // two tiles change, nothing between them shifts. `to` may point past
    // the current end, in which case the tiles between are padded with
    // gaps exactly like insertDraftCardAt.
    moveDraftCard(from, to) {
      if (this.state.status !== "playing") return { ok: false, error: "The round is paused." };
      if (!Number.isInteger(from) || from < 0 || from >= this.state.draft.length || !this.state.draft[from]) {
        return { ok: false, error: "That drafted card is no longer available." };
      }
      if (!Number.isInteger(to) || to < 0 || to > 4) return { ok: false, error: "Invalid position." };
      if (from === to) return { ok: true };
      const cardId = this.state.draft[from];
      if (to < this.state.draft.length) {
        const displaced = this.state.draft[to];
        this.state.draft[to] = cardId;
        this.state.draft[from] = displaced; // may be null -- a genuine swap into a gap
        this.save();
        return { ok: true };
      }
      this.state.draft[from] = null;
      while (this.state.draft.length < to) this.state.draft.push(null);
      this.state.draft[to] = cardId;
      while (this.state.draft.length && this.state.draft[this.state.draft.length - 1] === null) {
        this.state.draft.pop();
      }
      this.save();
      return { ok: true };
    }

    backspaceDraft() {
      // A trailing gap has nothing after it worth keeping -- trim it
      // before (and after) removing the actual rightmost letter, so
      // backspace always reads as "delete the last real tile" even once
      // Drag Mode has left gaps in the row.
      while (this.state.draft.length && this.state.draft[this.state.draft.length - 1] === null) {
        this.state.draft.pop();
      }
      if (!this.state.draft.length) return { ok: false, error: "The current word is already empty." };
      this.state.draft.pop();
      while (this.state.draft.length && this.state.draft[this.state.draft.length - 1] === null) {
        this.state.draft.pop();
      }
      this.save();
      return { ok: true };
    }

    clearDraft() {
      this.state.draft = [];
      this.save();
    }

    canSubmit() {
      const word = this.getDraftWord();
      // A gap left by Drag Mode (an untouched tile past wherever a card was
      // dropped) renders as a literal space -- word.length alone can't
      // catch that once the draft's been padded out to 5 slots.
      if (word.length !== 5 || word.includes(" ")) return { ok: false, error: "Build exactly five letters." };
      // Silly Word lifts the dictionary requirement for one submission.
      if (!this.guessSet.has(word) && !(Number(this.state.buffs?.sillyWord) > 0)) {
        return { ok: false, error: `${word} is not in the guess word list.` };
      }
      if (this.state.removedLetters.some(letter => word.includes(letter))) {
        return { ok: false, error: "That word contains a letter removed from this run." };
      }
      return { ok: true, word };
    }

    // True when the current draft, if submitted right now, would satisfy the
    // active quest -- lets the UI light the quest card up before the guess
    // is actually locked in.
    wouldDraftCompleteQuest() {
      const quest = this.state.activeQuest;
      if (!quest) return false;
      const word = this.getDraftWord();
      if (word.length !== 5 || word.includes(" ")) return false;
      const feedback = evaluateFeedback(this.state.secret, word);
      const requiredLetters = [];
      this.state.history.forEach(previous => {
        previous.word.split("").forEach((letter, index) => {
          if (previous.feedback[index] !== "grey") requiredLetters.push(letter);
        });
      });
      return Boolean(window.CuddleQuestBook?.evaluateQuest(quest, {
        word,
        feedback,
        history: this.state.history,
        knownAbsent: this.state.knownAbsent,
        knownPresent: this.state.knownPresent,
        revealedPositions: this.state.revealedPositions,
        requiredLetters,
        rareLetters: quest.rareLetters || []
      }));
    }

    // overLimit: a reward card, which goes on top of a full hand.
    _drawOne(overLimit = false) {
      if (!overLimit && this.getCountedHandSize() >= this.getHandLimit()) return null;
      while (true) {
        if (!this.state.deck.length && this.state.discard.length) {
          this.state.deck = shuffle(this.state.discard, this.random);
          this.state.discard = [];
        }
        const card = this.state.deck.pop();
        if (!card) return null;
        // Vowels and discovered positive glyphs are represented by their one
        // unlimited card, never by a finite draw-pile copy.
        if (this.isInfiniteGlyph(card.glyph)) continue;
        // A letter confirmed absent this round is dead weight -- drop it
        // instead of drawing it back into the hand.
        if (this.state.knownAbsent.includes(card.glyph)) continue;
        this.state.hand.push(card);
        return card;
      }
    }

    drawCards(count) {
      const drawn = [];
      for (let i = 0; i < count && this.getCountedHandSize() < this.getHandLimit(); i += 1) {
        const card = this._drawOne();
        if (!card) break;
        drawn.push(card);
      }
      return drawn;
    }

    drawToHandLimit() {
      return this.drawCards(Math.max(0, this.getHandLimit() - this.getCountedHandSize()));
    }

    // Exactly `count` cards (while the deck lasts), whatever the hand
    // size: a mulligan of 3 draws 3. Only the refill after a guess
    // (drawToHandLimit) goes by the hand size.
    drawExactly(count) {
      const drawn = [];
      for (let i = 0; i < count; i += 1) {
        const card = this._drawOne(true);
        if (!card) break;
        drawn.push(card);
      }
      return drawn;
    }

    // A hand is never cut down to its limit: a card given on top of a full
    // hand just stays until it's played, and the next refill draws nothing
    // until the hand is back under the limit. (Only an effect that shrinks
    // the hand on purpose, like Endurance Trial, takes cards away.)
    _makeRoomForRewardCard() {
      return true;
    }

    _addBonusCard(letterOrGlyph) {
      const glyph = glyphForLetter(letterOrGlyph);
      if (this.isInfiniteGlyph(glyph)) return null;
      if (!this._makeRoomForRewardCard()) return null;
      const card = this._newCard(glyph, "reward");
      this.state.hand.push(card);
      return card;
    }

    _drawRewardCards(count) {
      const drawn = [];
      for (let index = 0; index < count; index += 1) {
        if (!this._makeRoomForRewardCard()) break;
        const card = this._drawOne(true);
        if (!card) break;
        drawn.push(card);
      }
      return drawn;
    }

    _discardCards(cardIds) {
      const ids = new Set(cardIds);
      const removed = [];
      this.state.hand = this.state.hand.filter(card => {
        if (!ids.has(card.id) || this.isInfiniteCard(card)) return true;
        removed.push(card);
        if (card.source === "deck") this.state.discard.push(card);
        return false;
      });
      this.state.draft = this.state.draft.filter(id => !ids.has(id));
      return removed;
    }

    _updateKnowledge(word, feedback) {
      const statusesByLetter = Object.create(null);
      const maskedLetters = new Set();
      word.split("").forEach((letter, index) => {
        // "unknown" is a boss mask, not a result -- it must teach nothing, or
        // the hand would reveal what the board is deliberately hiding.
        if (feedback[index] === "unknown") {
          maskedLetters.add(letter);
          return;
        }
        (statusesByLetter[letter] ||= []).push(feedback[index]);
        if (feedback[index] === "green") this.state.revealedPositions[index] = letter;
      });
      const absent = new Set(this.state.knownAbsent);
      const present = new Set(this.state.knownPresent);
      Object.entries(statusesByLetter).forEach(([letter, statuses]) => {
        if (statuses.some(status => status !== "grey")) {
          present.add(letter);
          absent.delete(letter);
        } else if (!present.has(letter) && !maskedLetters.has(letter)) {
          // A grey copy only proves absence when no other copy of the
          // letter in this word was hidden: BELLE with its first L masked
          // and the second grey can still have an L (PULSE). Marking it
          // absent dropped every L card from the deck for the stage.
          absent.add(letter);
        }
      });
      this.state.knownAbsent = [...absent].sort();
      this.state.knownPresent = [...present].sort();

      // A hand card whose letter is now confirmed absent is dead weight --
      // discard it right away instead of leaving it to occupy a slot until
      // the player happens to play or mulligan it. New draws already skip
      // known-absent letters entirely (see _drawOne); this is the matching
      // cleanup for a copy already dealt before its letter was known --
      // including one sitting in hand marked "?" from an earlier masked
      // guess (Count Only, Delayed Feedback) that only just resolved.
      const deadCardIds = this.state.hand
        .filter(card => (
          !this.isInfiniteCard(card)
          && !this.state.draft.includes(card.id)
          && this.getCardKnowledgeStatus(card.glyph) === "red"
        ))
        .map(card => card.id);
      if (deadCardIds.length) this._discardCards(deadCardIds);
    }

    // A hand over its limit is left alone (see _makeRoomForRewardCard):
    // cards beyond it stay until they're played. Still called on load and
    // after letters turn infinite, so it stays as a no-op.
    _trimHandToLimit() {}

    _syncInfiniteCards() {
      const previous = new Set([
        ...ALWAYS_AVAILABLE_VOWELS,
        ...(Array.isArray(this.state.infiniteGlyphs) ? this.state.infiniteGlyphs : [])
      ]);
      const activeGlyphs = new Set([...ALWAYS_AVAILABLE_VOWELS, ...this._baseDeckGlyphs()]);
      const unlocked = new Set(ALWAYS_AVAILABLE_VOWELS);
      previous.forEach(glyph => {
        if (activeGlyphs.has(glyph)) unlocked.add(glyph);
      });
      activeGlyphs.forEach(glyph => {
        const status = this.getCardKnowledgeStatus(glyph);
        if (status === "yellow" || status === "green") unlocked.add(glyph);
      });

      const isUnlockedCard = card => Boolean(card && unlocked.has(card.glyph));
      this.state.deck = this.state.deck.filter(card => !isUnlockedCard(card));
      this.state.discard = this.state.discard.filter(card => !isUnlockedCard(card));
      this.state.hand = this.state.hand.filter(card => (
        card && card.glyph && card.source !== "infinite" && !unlocked.has(card.glyph)
      ));
      // A letter culled from the run (Pruning Shears can take a vowel) has
      // no card at all: no word may use it.
      (this.state.removedLetters || []).forEach(letter => unlocked.delete(glyphForLetter(letter)));
      this.state.infiniteGlyphs = [...unlocked].sort();
      this.state.infiniteGlyphs.forEach(glyph => {
        this.state.hand.push({ id: `infinite-${glyph}`, glyph, source: "infinite" });
      });
      this._trimHandToLimit();
      return this.state.infiniteGlyphs.filter(glyph => !previous.has(glyph));
    }

    submitDraft() {
      const validation = this.canSubmit();
      if (!validation.ok) return validation;
      // A normal Wordle stage no longer has a hard guess cap -- only a
      // boss encounter is still pass/fail within its turn count, since
      // that's the one place "out of guesses" is a real defeat rather
      // than just missing this round's solve-speed Points bonus (see
      // _solveGuessThreshold() and the solved branch below).
      if (this.state.guessesUsed >= this._hardGuessLimit()) {
        return { ok: false, error: "No guesses remain." };
      }

      const word = validation.word;
      const feedback = evaluateFeedback(this.state.secret, word);
      const yellowCount = feedback.filter(result => result === "yellow").length;
      const greenCount = feedback.filter(result => result === "green").length;
      const greyCount = feedback.filter(result => result === "grey").length;
      const shielded = this.state.buffs.greyShield > 0;
      // Permanent upgrades can change all three tile values. Boss rounds
      // are still pass/fail (a miss on the last guess still loses the
      // encounter), but tile points now accrue there too.
      const scoringUpgrades = this.state.upgrades || {};
      const colourBonus = Number(scoringUpgrades.yellowPoints) || 0;
      const greyValue = Number(scoringUpgrades.greyPoints) || 0;
      const coloursDisabled = Number(scoringUpgrades.zeroColourPoints) > 0;
      const yellowValue = coloursDisabled ? 0 : YELLOW_POINTS + colourBonus + (Number(scoringUpgrades.yellowOnlyPoints) || 0);
      const greenValue = coloursDisabled ? 0 : GREEN_POINTS + colourBonus + (Number(scoringUpgrades.greenOnlyPoints) || 0);
      // Special board tiles (cuddle-points-money.js) pay out here, inside the
      // scoring step, so a points square counts toward this guess's row score
      // -- and toward a solve on this very guess -- before the round
      // resolves further down.
      // A guess past the round's quick-solve window scores like any other
      // and pays its penalty on top (see latePenalty below).
      const lateGuess = this.state.guessesUsed + 1 > this._solveGuessThreshold();
      const tilePointsRaw = typeof this._scoreSpecialTiles === "function"
        ? Math.max(0, Number(this._scoreSpecialTiles(this.state.history.length, feedback)) || 0)
        : 0;
      const tilePoints = tilePointsRaw;
      // Colour Surge pays half points a green, so a row's colour total is
      // rounded down (two greens at +0.5 make +1).
      const colourPoints = Math.floor(greyCount * greyValue + yellowCount * yellowValue + greenCount * greenValue + 1e-9);
      const scoreDelta = colourPoints + tilePoints;
      if (shielded) this.state.buffs.greyShield -= 1;

      const activeQuest = this.state.activeQuest;
      // Capture clue knowledge before this guess updates it. Otherwise a grey
      // in the submitted word would incorrectly make the hard-mode quest fail
      // against the very guess currently being evaluated.
      const questKnowledge = {
        knownAbsent: Array.isArray(this.state.knownAbsent) ? this.state.knownAbsent.slice() : [],
        knownPresent: Array.isArray(this.state.knownPresent) ? this.state.knownPresent.slice() : [],
        revealedPositions: Array.isArray(this.state.revealedPositions)
          ? this.state.revealedPositions.slice()
          : Array(5).fill(null)
      };
      const draftIds = unique(this.state.draft);
      const draftCards = this.getDraftCards();
      this._discardCards(draftIds);
      this.state.draft = [];

      // Both of these are explicitly "this turn only", so they expire on the
      // submission that used them rather than lingering into the next guess.
      if (Number(this.state.buffs?.sillyWord) > 0) this.state.buffs.sillyWord = 0;
      this.state.hand = this.state.hand.filter(card => card.source !== "extra");

      // Boss constraints sit between the true feedback and both what the
      // board shows and what the player is allowed to learn from it.
      // Captured before guessesUsed increments below, so it reflects
      // whether the constraint applied to THIS guess specifically.
      const bossActiveThisGuess = this._bossActive();
      const masked = this._applyBossFeedback(word, feedback);
      const maskedIndices = Array.isArray(masked.indices) ? masked.indices : [];
      // Both a withheld tile and a lying one leave their letter unresolved.
      const unresolvedIndices = maskedIndices.filter(
        index => masked.shown[index] === "unknown" || masked.learn[index] === "unknown"
      );
      if (unresolvedIndices.length) this._markUnknownGlyphs(word, unresolvedIndices);
      this._updateKnowledge(word, masked.learn);
      const infiniteUnlocked = this._syncInfiniteCards();
      // A finite consonant leaves once if it appeared in the submitted word.
      // Positive consonants stay in one counted slot; vowels remain outside the limit.
      const replacements = this.drawToHandLimit();

      this.state.guessesUsed += 1;
      this.state.score += scoreDelta;
      this.state.roundScore += scoreDelta;

      // Past the round's quick-solve window, every extra guess costs
      // points instead of just missing the solve-speed bonus below.
      const latePenalty = lateGuess ? this._lateGuessPenalty(this.state.guessesUsed) : 0;
      if (latePenalty > 0) {
        this.state.score -= latePenalty;
        this.state.roundScore -= latePenalty;
      }

      this.state.draft = [];
      this.state.suggestedWord = null;

      const entry = {
        word,
        feedback,
        // What the board is allowed to render. Identical to `feedback` in an
        // ordinary round; a boss can mask, recolour or falsify it.
        shownFeedback: masked.shown,
        // Which tiles the round's effect claimed on this guess, so the board
        // can keep marking them after the fact exactly as it marked them
        // before the guess was submitted.
        maskedIndices,
        bossCounts: masked.counts || null,
        // Arrow Signs: the arrows its marked tiles show instead of colours.
        umtArrows: masked.arrows || null,
        deferred: Boolean(masked.deferred),
        fakeFeedback: Boolean(masked.fake),
        // Whether the active boss's constraint actually applied to this
        // specific guess -- a boss's window can end mid-round, so later
        // guesses in the same boss round are ordinary again.
        bossActive: bossActiveThisGuess,
        scoreDelta,
        // Points squares hit by this guess (part of scoreDelta), so the
        // cash-out can name them.
        squarePoints: tilePoints,
        latePenalty,
        yellowCount,
        greenCount,
        greyCount,
        // What each tile colour was worth for THIS guess, so the cash-out
        // screen can show the split (see rowBreakdown in
        // cuddle-money-mode.js) instead of one opaque scoreDelta. Rates move
        // with upgrades mid-run, so they're recorded per guess rather than
        // recomputed from the current upgrades later.
        tileRates: { green: greenValue, yellow: yellowValue, grey: greyValue },
        shielded,
        usedCards: draftCards.map(card => card.glyph),
        replacements: replacements.length,
        infiniteUnlocked,
        questId: activeQuest?.id || null,
        questComplete: false,
        earlyBonus: 0
      };

      let questComplete = false;
      if (activeQuest) {
        const requiredLetters = [];
        this.state.history.forEach(previous => {
          previous.word.split("").forEach((letter, index) => {
            if (previous.feedback[index] !== "grey") requiredLetters.push(letter);
          });
        });
        questComplete = Boolean(window.CuddleQuestBook?.evaluateQuest(activeQuest, {
          word,
          feedback,
          history: this.state.history,
          knownAbsent: questKnowledge.knownAbsent,
          knownPresent: questKnowledge.knownPresent,
          revealedPositions: questKnowledge.revealedPositions,
          requiredLetters,
          rareLetters: activeQuest.rareLetters || []
        }));
        entry.questComplete = questComplete;
        // Quests are worth nothing on their own -- the points only exist once
        // Quest Value / Quest Head Start have been taken.
        if (questComplete) {
          // Reward Refresh level 3: every finished quest also pays +10.
          const questBonus = (Number(this.state.upgrades.questPoints) || 0)
            + (this._ledgerLevel("questRefreshes") >= 3 ? 10 : 0);
          // Quest Value level 3: and +$2.
          if (this._ledgerLevel("questPoints") >= 3) {
            this.state.cuddleMoney = Math.max(0, (Number(this.state.cuddleMoney) || 0) + 2);
            entry.questMoney = 2;
          }
          if (questBonus > 0) {
            entry.questBonus = questBonus;
            this.state.score += questBonus;
            this.state.roundScore += questBonus;
          }
        }
        // Quest Trial: a quest rides on every guess of this fight, and
        // missing one costs points instead of just the reward -- that
        // stakes-both-ways pressure is the whole point of the boss.
        if (!questComplete && this.state.boss?.id === "questTrial") {
          const penalty = Math.min(QUEST_TRIAL_PENALTY, this.state.score);
          if (penalty > 0) {
            entry.questTrialPenalty = penalty;
            this.state.score -= penalty;
          }
        }
        this.state.activeQuest = null;
      }

      const solved = word === this.state.secret;
      if (solved) {
        // Unused guesses and unspent mulligans both pay out on a solve,
        // boss rounds included now. The guess side is measured against
        // _solveGuessThreshold(), not a flat six -- it tightens as boss
        // gates clear -- and clamped at zero since guesses are no longer
        // capped at that threshold: a normal round can now run past it
        // and still solve, just without this bonus.
        const solveThreshold = this._solveGuessThreshold();
        const earlyBonus = Math.max(0, solveThreshold - this.state.guessesUsed)
          * (EARLY_GUESS_POINTS + this.state.upgrades.earlyRoundPoint);
        // Flat, on top of the scaled-by-unused-guesses bonus above --
        // rewards solving inside the window at all, not just how many
        // guesses were left over when it happened.
        const earlySolveBonus = this.state.guessesUsed <= solveThreshold ? EARLY_SOLVE_BONUS : 0;
        // A late solve keeps nothing but its penalty: no mulligan bonus.
        const mulliganBonus = this.state.guessesUsed > solveThreshold ? 0 : Math.max(0, Number(this.state.mulligansLeft) || 0)
          * (UNUSED_MULLIGAN_POINTS + (Number(this.state.upgrades.mulliganPointBonus) || 0));
        entry.earlyBonus = earlyBonus;
        entry.earlySolveBonus = earlySolveBonus;
        entry.mulliganBonus = mulliganBonus;
        // Mulligan Dividend level 3: each unused mulligan also pays $1.
        if (mulliganBonus > 0 && (Number(this.state.balanceRewardCounts?.mulliganValueBoost) || 0) >= 3) {
          const mulliganMoney = Math.max(0, Number(this.state.mulligansLeft) || 0);
          this.state.cuddleMoney = Math.max(0, (Number(this.state.cuddleMoney) || 0) + mulliganMoney);
          entry.mulliganMoney = mulliganMoney;
        }
        this.state.score += earlyBonus + earlySolveBonus + mulliganBonus;
        this.state.roundScore += earlyBonus + earlySolveBonus + mulliganBonus;
        this.state.pendingRoundEnd = {
          type: "solved",
          word,
          secret: this.state.secret,
          earlyBonus,
          earlySolveBonus,
          mulliganBonus,
          score: this.state.score,
          target: this.getTarget()
        };
      } else if (this.state.guessesUsed >= this._hardGuessLimit()) {
        // Only bosses and strict stages have a limit (see _hardGuessLimit);
        // a normal stage just keeps accepting guesses until it's solved,
        // however many that takes.
        this.state.pendingRoundEnd = {
          type: "outOfGuesses",
          secret: this.state.secret,
          score: this.state.score,
          target: this.getTarget()
        };
      }
      this.state.history.push(entry);

      // Delayed Feedback: the row before this one gets its real colours now.
      // Runs on every guess, whatever masked the row (boss, challenge or
      // ratchet), so the last affected row is revealed one late as well.
      if (this.state.history.some(item => item?.deferred)) {
        const released = this._releaseDeferredFeedback();
        if (released) {
          this._syncInfiniteCards();
          this.drawToHandLimit();
        }
      }

      const scoreParts = [];
      if (yellowCount) scoreParts.push(`${yellowCount} yellow`);
      if (greenCount) scoreParts.push(`${greenCount} green`);
      if (greyCount) {
        const greyScore = greyCount * greyValue;
        scoreParts.push(`${greyCount} grey${greyCount === 1 ? "" : "s"}: ${greyScore >= 0 ? "+" : ""}${greyScore}`);
      }
      // The headline is the guess's own tile points only; the solve's extras
      // are listed after it under the names the cash-out uses, so the two
      // never seem to disagree.
      const extraParts = [];
      if (entry.earlyBonus) extraParts.push(`+${entry.earlyBonus} for solving early`);
      if (entry.mulliganBonus) extraParts.push(`+${entry.mulliganBonus} unused mulligans${entry.mulliganMoney ? ` and +$${entry.mulliganMoney}` : ""}`);
      if (entry.questMoney) extraParts.push(`Quest Value +$${entry.questMoney}`);
      const unlocked = entry.infiniteUnlocked.length
        ? ` ${entry.infiniteUnlocked.join(", ")} now ${entry.infiniteUnlocked.length === 1 ? "stays" : "stay"} in your hand.`
        : "";
      this.state.lastMessage = `${word}: ${scoreDelta >= 0 ? "+" : ""}${scoreDelta} points from the tiles${scoreParts.length ? ` (${scoreParts.join(", ")})` : ""}.`
        + (extraParts.length ? ` Solve bonus: ${extraParts.join(", ")}.` : "")
        + unlocked;

      if (questComplete) {
        this.state.status = "questReward";
        this.state.questRewardChoices = window.CuddleQuestBook?.rewardChoices(3, this.random) || [];
        // Reward Refresh: 2, 3, then 3 free swaps (level 3 pays +10 a quest
        // instead, above).
        this.state.questRewardRefreshesLeft = this.state.upgrades.questRefreshes > 0 ? Math.min(3, this.state.upgrades.questRefreshes + 1) : 0;
        // Double Pick (boss reward): pick two of the three options instead
        // of just one.
        this.state.questRewardPicksRemaining = this.state.upgrades.questDoublePick ? 2 : 1;
      } else {
        if (activeQuest) {
          this.state.lastMessage += ` Quest missed: ${activeQuest.title}.`;
          if (entry.questTrialPenalty) {
            this.state.lastMessage += ` -${entry.questTrialPenalty} points.`;
          }
        }
        if (this.state.pendingRoundEnd) this._resolvePendingRoundEnd();
        else this._ensureQuestForNextGuess();
      }

      this.save();
      return {
        ok: true,
        word,
        feedback,
        scoreDelta,
        earlyBonus: entry.earlyBonus,
        infiniteUnlocked,
        solved,
        questComplete
      };
    }

    // A badge's level as the reward book counts it (one entry per pick).
    _ledgerLevel(id) {
      const history = Array.isArray(this.state?.rewardBookHistory) ? this.state.rewardBookHistory : [];
      return history.filter(entry => entry && entry.id === id).length;
    }

    getMulliganLimit() {
      return BASE_MULLIGAN_SIZE + this.state.upgrades.mulliganSize;
    }

    // Steady Hand: only one mulligan until this many guesses are in --
    // one in world one, two in world two, three in world three.
    _steadyHandTurns() {
      const stage = Number(this.state?.boss?.stage) || (Array.isArray(this.state?.bossGatesDone) ? this.state.bossGatesDone.length + 1 : 1);
      return Math.max(1, Math.min(3, stage));
    }

    // Whether this guess's one Steady Hand mulligan has been used (the
    // boss here, or the challenge in cuddle-rebalance-v5.js). Each limited
    // guess allows one; the real count (mulligansLeft) goes down as usual
    // underneath, so a guess after the limit has whatever is left.
    _steadyHandKey() {
      return `${this.state.runId || ""}:${this.state.round || 0}:${this.state.secret || ""}:${Number(this.state.guessesUsed || 0)}`;
    }
    _steadyHandSpent() {
      return this.state.umtSteadyHandSpent === this._steadyHandKey();
    }
    _markSteadyHandSpent() {
      this.state.umtSteadyHandSpent = this._steadyHandKey();
    }

    // How many mulligans a one-per-guess limit (Steady Hand, Locked
    // Opener) still allows on this guess: 1, or 0 once used; null when no
    // such limit is on. The challenge layers add their own to this.
    mulliganWindowCap() {
      const steadyHand = this.state.boss?.id === "noMulligans" && Number(this.state.guessesUsed || 0) < this._steadyHandTurns();
      return steadyHand ? (this._steadyHandSpent() ? 0 : 1) : null;
    }

    mulligan(cardIds) {
      if (this.state.status !== "playing") return { ok: false, error: "The round is paused." };
      const steadyHand = this.state.boss?.id === "noMulligans" && Number(this.state.guessesUsed || 0) < this._steadyHandTurns();
      if (steadyHand && this._steadyHandSpent()) {
        return { ok: false, error: "Steady Hand: only one mulligan on this guess." };
      }
      const ids = unique(cardIds || []);
      if (this.state.mulligansLeft <= 0) return { ok: false, error: "No mulligans remain this round." };
      if (!ids.length || ids.length > this.getMulliganLimit()) {
        return { ok: false, error: `Choose 1–${this.getMulliganLimit()} cards.` };
      }
      if (ids.some(id => this.state.draft.includes(id))) {
        return { ok: false, error: "Return drafted cards before using a mulligan." };
      }
      if (ids.some(id => !this.getHandCard(id))) return { ok: false, error: "One selected card is unavailable." };
      if (ids.some(id => this.isInfiniteCard(this.getHandCard(id)))) {
        return { ok: false, error: "Unlimited cards cannot be mulliganed." };
      }
      this._discardCards(ids);
      // As many back as went out, whatever the hand size.
      // Bigger Mulligan level 3: every mulligan draws one extra letter.
      const bigMulligan = (Array.isArray(this.state.rewardBookHistory) ? this.state.rewardBookHistory : [])
        .filter(entry => entry && entry.id === "mulliganSize").length;
      const extraDraw = bigMulligan >= 3 ? 1 : 0;
      const replacements = this.drawExactly(ids.length + extraDraw);
      this.state.mulligansLeft -= 1;
      if (steadyHand) this._markSteadyHandSpent();
      this.state.lastMessage = `Mulligan: replaced ${Math.min(ids.length, replacements.length)} card${Math.min(ids.length, replacements.length) === 1 ? "" : "s"}${extraDraw && replacements.length > ids.length ? ", +1 extra letter (Bigger Mulligan)" : ""}.`;
      this.save();
      return { ok: true, replacements: replacements.length };
    }

    getCardKnowledgeStatus(cardOrGlyph) {
      const glyph = typeof cardOrGlyph === "string" ? cardOrGlyph : cardOrGlyph?.glyph;
      if (!glyph) return "unused";
      const positiveLetter = glyphForLetter(glyph);
      if (this.state.revealedPositions.includes(positiveLetter)) return "green";
      let sawYellow = false;
      for (const entry of this.state.history) {
        for (let index = 0; index < String(entry.word || "").length; index += 1) {
          if (entry.word[index] !== positiveLetter) continue;
          if (entry.feedback?.[index] === "green") return "green";
          if (entry.feedback?.[index] === "yellow") sawYellow = true;
        }
      }
      if (sawYellow || this.state.knownPresent.includes(positiveLetter)) return "yellow";
      const absent = new Set(this.state.knownAbsent);
      if (absent.has(positiveLetter)) return "red";
      return "unused";
    }

    canBuildWord(word, cards = this.state.hand) {
      const tokens = tokensForWord(word);
      if (!tokens) return false;
      const available = Object.create(null);
      const unlimited = new Set();
      cards.forEach(card => {
        if (this.isInfiniteCard(card)) unlimited.add(card.glyph);
        else available[card.glyph] = (available[card.glyph] || 0) + 1;
      });
      return tokens.every(token => {
        if (unlimited.has(token)) return true;
        if ((available[token] || 0) <= 0) return false;
        available[token] -= 1;
        return true;
      });
    }

    getFeasibleWords(limit = 400) {
      const feasible = [];
      const draftSet = new Set(this.state.draft);
      const cards = this.state.hand.filter(card => (
        this.isInfiniteCard(card) || !draftSet.has(card.id)
      ));
      for (const word of this.getActiveWords()) {
        if (this.canBuildWord(word, cards)) feasible.push(word);
        if (feasible.length >= limit) break;
      }
      return feasible;
    }

    getRareLetters(count = 6) {
      const active = this.getActiveWords();
      const frequencies = LETTERS
        .filter(letter => !VOWELS.has(letter) && !this.state.removedLetters.includes(letter))
        .map(letter => ({ letter, count: active.reduce((sum, word) => sum + Number(word.includes(letter)), 0) }))
        .filter(item => item.count > 0)
        .sort((a, b) => a.count - b.count || a.letter.localeCompare(b.letter));
      return frequencies.slice(0, count).map(item => item.letter);
    }

    _ensureQuestForNextGuess() {
      if (this.state.status !== "playing" || this.state.activeQuest) return;
      const nextGuess = this.state.guessesUsed + 1;
      if (nextGuess > this._effectiveMaxGuesses()) return;
      // Quest Trial and Endurance Trial force a quest on every guess,
      // regardless of the player's own Quest Cadence upgrades -- that
      // constant pressure (and its penalty for missing one) is the whole
      // fight.
      const everyGuess = ["questTrial", "questEndurance"].includes(this.state.boss?.id);
      if (!everyGuess && !isQuestGuess(nextGuess, this.state.upgrades.questCadence)) return;
      const feasibleWords = this.getFeasibleWords();
      this.state.activeQuest = window.CuddleQuestBook?.createQuest({
        feasibleWords,
        secret: this.state.secret,
        history: this.state.history,
        knownAbsent: this.state.knownAbsent,
        knownPresent: this.state.knownPresent,
        revealedPositions: this.state.revealedPositions,
        rareLetters: this.getRareLetters(),
        random: this.random
      }) || {
        id: "validPlay",
        icon: "🃏",
        title: "Make It Count",
        description: "Any valid word."
      };
    }

    refreshQuestRewards() {
      if (this.state.status !== "questReward") return { ok: false, error: "No quest reward is open." };
      if (this.state.questRewardRefreshesLeft <= 0) return { ok: false, error: "No reward refreshes remain." };
      this.state.questRewardRefreshesLeft -= 1;
      // Deliberately leaves questRewardPicksRemaining untouched: a refresh
      // swaps in a fresh set of options, it doesn't refund picks already
      // spent -- resetting it here would let a Double Pick player refresh
      // in between their two picks to draw from more than the intended
      // two-of-three.
      this.state.questRewardChoices = window.CuddleQuestBook?.rewardChoices(3, this.random) || [];
      this.save();
      return { ok: true };
    }

    chooseQuestReward(rewardId) {
      if (this.state.status !== "questReward") return { ok: false, error: "No quest reward is open." };
      if (!this.state.questRewardChoices.some(reward => reward.id === rewardId)) {
        return { ok: false, error: "That reward is not available." };
      }

      let message;
      if (this.state.pendingRoundEnd?.type === "solved"
          && this.state.score >= this.getTarget()
          && this.state.round < THRESHOLDS.length) {
        this.state.deferredRewards.push(rewardId);
        message = "Reward banked for the opening hand of the next round.";
      } else {
        message = this._applyRewardEffect(rewardId);
      }
      this.state.lastMessage = message || "Quest reward applied.";
      this.state.questRewardChoices = [];
      this.state.questRewardRefreshesLeft = 0;

      if (this.state.pendingRoundEnd) this._resolvePendingRoundEnd();
      else {
        this.state.status = "playing";
        this._ensureQuestForNextGuess();
      }
      this.save();
      return { ok: true, message: this.state.lastMessage };
    }

    _hiddenPositions() {
      return this.state.revealedPositions
        .map((letter, index) => (letter ? null : index))
        .filter(index => index !== null);
    }

    // Position Peek's actual effect (reveal one hidden position, promote
    // that letter to reusable) -- shared so it behaves identically whether
    // it fires as a regular banked reward or as Short Hand's deferred boss
    // reward (see _clearBoss/_beginRound: applying it AT boss-clear time
    // would read the just-solved secret, where every position is already
    // revealed by the winning guess itself -- worthless -- so _clearBoss
    // banks it via state.pendingPositionPeek and _beginRound runs it once
    // the next round's fresh secret exists).
    _revealPositionPeek() {
      const hidden = this._hiddenPositions();
      if (!hidden.length) {
        const drawn = this._drawRewardCards(2);
        return `Every position was already known, so you refreshed ${drawn.length} consonant card${drawn.length === 1 ? "" : "s"}.`;
      }
      const index = hidden[Math.floor(this.random() * hidden.length)];
      const letter = this.state.secret[index];
      this.state.revealedPositions[index] = letter;
      this.state.knownPresent = unique([...this.state.knownPresent, letter]).sort();
      this._syncInfiniteCards();
      this.drawToHandLimit();
      return `Position ${index + 1} is ${letter}; ${glyphForLetter(letter)} now stays in hand.`;
    }

    // Margin Note (openingClue): reveals, for free, that some letter is in
    // the secret -- yellow, not green. Unlike _revealPositionPeek/
    // "revealLocation" above (an earned Guesser Hint charge, or a quest/boss
    // reward), this fires automatically at the start of every round for
    // free, so it should never hand out an exact position for nothing --
    // that would trivialize hard mode, where position information is the
    // scarce resource.
    _applyOpeningClue() {
      const hidden = this._hiddenPositions();
      if (!hidden.length) {
        const drawn = this._drawRewardCards(1);
        return `Every position was already known, so Margin Note refreshed ${drawn.length} finite card instead.`;
      }
      const index = hidden[Math.floor(this.random() * hidden.length)];
      const letter = this.state.secret[index];
      this.state.knownPresent = unique([...this.state.knownPresent, letter]).sort();
      this._syncInfiniteCards();
      this.drawToHandLimit();
      return `Margin Note: ${glyphForLetter(letter)} is in the answer (position unknown); it now stays in hand.`;
    }

    _randomHandLetter() {
      if (!this.state.hand.length) return null;
      const card = this.state.hand[Math.floor(this.random() * this.state.hand.length)];
      return glyphForLetter(card.glyph);
    }

    _applyRewardEffect(rewardId) {
      switch (rewardId) {
        case "rouletteSecret": {
          const drawn = this._drawRewardCards(3);
          return `Roulette Draw refreshed ${drawn.length} consonant card${drawn.length === 1 ? "" : "s"}; the answer stayed the same.`;
        }
        case "revealHistory": {
          const pool = shuffle(
            this.state.discard.filter(card => !this.isInfiniteGlyph(card.glyph)),
            this.random
          ).slice(0, 2);
          if (!pool.length) {
            const drawn = this._drawRewardCards(2);
            return `No discard was available, so Recover refreshed ${drawn.length} consonant card${drawn.length === 1 ? "" : "s"}.`;
          }
          const added = pool.map(card => this._addBonusCard(card.glyph)).filter(Boolean);
          return `Recover copied ${added.length ? added.map(card => card.glyph).join(" and ") : "no additional cards"} into the counted hand.`;
        }
        case "stealthGuess":
          this.state.buffs.greyShield += 1;
          return "Stealth Guess armed: the next guess ignores grey penalties.";
        case "revealGreen":
          return this._revealPositionPeek();
        case "nonsense": {
          const glyphs = this._baseDeckGlyphs().filter(glyph => !this.isInfiniteGlyph(glyph));
          const added = [];
          for (let i = 0; i < 2 && glyphs.length; i += 1) {
            const glyph = glyphs[Math.floor(this.random() * glyphs.length)];
            const card = this._addBonusCard(glyph);
            if (card) added.push(card.glyph);
          }
          return `Nonsense replaced finite cards with ${added.length ? added.join(" and ") : "no new letters"}.`;
        }
        case "letterProbe": {
          const letter = this._randomHandLetter();
          if (!letter) return "There was no hand card to probe.";
          const count = this.state.secret.split("").filter(value => value === letter).length;
          if (!count) this.state.knownAbsent = unique([...this.state.knownAbsent, letter]).sort();
          else {
            this.state.knownPresent = unique([...this.state.knownPresent, letter]).sort();
            this._syncInfiniteCards();
            this.drawToHandLimit();
          }
          return `Probe result: ${letter} appears ${count} time${count === 1 ? "" : "s"} in the secret${count ? " and is now stays in hand" : ""}.`;
        }
        case "revealLocation": {
          const hidden = this._hiddenPositions();
          if (!hidden.length) {
            const drawn = this._drawRewardCards(1);
            return `Every position was already known, so you refreshed ${drawn.length} finite card instead.`;
          }
          const index = hidden[Math.floor(this.random() * hidden.length)];
          const letter = this.state.secret[index];
          this.state.revealedPositions[index] = letter;
          this.state.knownPresent = unique([...this.state.knownPresent, letter]).sort();
          this._syncInfiniteCards();
          this.drawToHandLimit();
          return `Position ${index + 1} is ${letter}; ${glyphForLetter(letter)} now stays in hand.`;
        }
        case "letterProfile": {
          const letter = this._randomHandLetter();
          if (!letter) return "There was no hand card to profile.";
          const count = this.state.secret.split("").filter(value => value === letter).length;
          if (!count) this.state.knownAbsent = unique([...this.state.knownAbsent, letter]).sort();
          else {
            this.state.knownPresent = unique([...this.state.knownPresent, letter]).sort();
            this._syncInfiniteCards();
            this.drawToHandLimit();
          }
          return `Profile: ${letter} occurs ${count} time${count === 1 ? "" : "s"}${count ? " and is now stays in hand" : ""}.`;
        }
        default:
          return "Quest reward applied.";
      }
    }

    _resolvePendingRoundEnd() {
      const pending = this.state.pendingRoundEnd;
      if (!pending) return;
      this.state.pendingRoundEnd = null;
      this.state.lastRoundSummary = {
        round: this.state.round,
        secret: pending.secret,
        score: this.state.score,
        roundScore: this.state.roundScore,
        target: this.getTarget(),
        earlyBonus: pending.earlyBonus || 0,
        guesses: this.state.guessesUsed
      };

      if (pending.type === "outOfGuesses") {
        this.state.status = "lost";
        // Boss rounds like Short Hand can shorten the cap below the usual
        // six, so the message has to name the guess count that actually
        // applied this round rather than assuming it was always six.
        const hardLimit = this._hardGuessLimit();
        const guessLimit = Number.isFinite(hardLimit) ? hardLimit : this._effectiveMaxGuesses();
        this.state.failureReason = this.isBossRound()
          ? `The ${this.state.boss.title} boss kept ${pending.secret} hidden for all ${guessLimit} guesses.`
          : `You did not find ${pending.secret} within this stage's ${guessLimit}-guess limit.`;
        return;
      }

      // A boss round is pass/fail: solving it is the whole requirement, and
      // no threshold applies because nothing scored.
      if (this.isBossRound()) {
        this._clearBoss();
        return;
      }

      if (this.state.score < this.getTarget()) {
        this.state.status = "lost";
        this.state.failureReason = `You solved ${pending.secret}, but needed ${this.getTarget()} total points to continue.`;
        return;
      }

      this.state.status = "upgrade";
      this.state.upgradePhase = "round";
      this.state.upgradeMilestone = null;
      this.state.upgradeChoices = this._generateUpgradeChoices();
    }

    // Beating a boss grants its own permanent upgrade on top of the ordinary
    // post-round reward pick. The final boss ends the run instead.
    _clearBoss() {
      const boss = this.state.boss;
      // Short Hand's ten letters were only ever removed "for this round" --
      // put them back now that the round is actually over, without
      // disturbing any permanent removal (e.g. Deep Cull) sitting alongside
      // them in the same list.
      if (boss?.tempRemovedLetters?.length) {
        const temp = new Set(boss.tempRemovedLetters);
        this.state.removedLetters = (this.state.removedLetters || []).filter(letter => !temp.has(letter));
      }
      this.state.boss = null;
      this.state.bossesCleared += 1;
      this.state.unknownGlyphs = [];
      // Marks the gate as resolved so _advanceRound drops into the round it
      // was guarding instead of offering the same boss again.
      this.state.bossGatesDone = unique([...(this.state.bossGatesDone || []), boss?.gate].filter(Boolean));
      this.state.lastClearedBossGate = boss?.gate || null;

      // Position Peek can't do anything useful against the secret that was
      // JUST solved to beat this boss -- bank it instead (via its own flag,
      // NOT state.deferredRewards -- see _beginRound's note on why that
      // array is a dead end here), so it actually fires once the next
      // round's fresh secret exists.
      let rewardMessage;
      if (boss?.rewardId === "revealGreen") {
        this.state.pendingPositionPeek = true;
        rewardMessage = "Position Peek will reveal a letter once your next round begins.";
      } else {
        rewardMessage = this._applyBossReward(boss?.rewardId);
      }

      if (boss?.gate === "final") {
        this.state.status = "won";
        this.state.failureReason = null;
        this.state.lastMessage = `You beat the final boss: ${boss.title}.`;
        return;
      }

      this.state.status = "upgrade";
      this.state.upgradePhase = "round";
      this.state.upgradeMilestone = null;
      this.state.upgradeChoices = this._generateUpgradeChoices();
      this.state.lastMessage = rewardMessage
        ? `${boss?.title || "Boss"} cleared. ${rewardMessage}`
        : `${boss?.title || "Boss"} cleared.`;
    }

    _applyBossReward(rewardId) {
      const reward = window.CuddleQuestBook?.getBossReward?.(rewardId);
      if (!reward) return "";
      switch (rewardId) {
        case "cullRare": {
          const letters = this._removalCandidates(DEEP_CULL_LETTERS);
          if (!letters.length) return "No letters were safe to remove.";
          this.state.removedLetters = unique([...this.state.removedLetters, ...letters]).sort();
          return `Deep Cull removed ${letters.join(", ")}.`;
        }
        case "doubleMulligans":
          this.state.upgrades.doubleMulligans += 1;
          return "Every mulligan you get is now doubled.";
        case "biggerMulligans":
          // Enough headroom that a mulligan can swap the whole counted hand.
          this.state.upgrades.mulliganSize = Math.max(
            this.state.upgrades.mulliganSize,
            BASE_HAND_SIZE - BASE_MULLIGAN_SIZE
          );
          return "Mulligans now replace up to five cards.";
        case "richerColours":
          this.state.upgrades.yellowPoints += 2;
          return "Yellow and green tiles are worth 2 points more each.";
        case "freeVowelSweep":
          this.state.upgrades.freeVowelSweep += 1;
          return "Each round now opens with a free vowel sweep.";
        case "openingClue":
          // Consumed by beginCuddleV3Round: for each stacked point here it
          // fires one _applyOpeningClue() at the start of every future
          // SCORING round (never a boss round, and never the one that just
          // ended -- unlike Position Peek this doesn't need banking, since
          // it's a standing multiplier rather than a one-shot reveal of the
          // secret that was just solved).
          this.state.cuddleBonuses = this.state.cuddleBonuses || {};
          this.state.cuddleBonuses.openingClue = Number(this.state.cuddleBonuses.openingClue || 0) + 1;
          return "Margin Note: every future round now opens with a letter's presence revealed.";
        // revealGreen (Position Peek) is NOT handled here: applying it at
        // boss-clear time would read the secret that was JUST solved to
        // beat this boss -- every position is already known by then, so
        // it's always worthless. _clearBoss banks it via
        // state.pendingPositionPeek instead, so it actually fires (via
        // _applyRewardEffect, from _beginRound) once the next round's
        // fresh secret exists.
        case "questHead":
          this.state.upgrades.questPoints += 10;
          return "Quests are worth 10 points more.";
        case "questDoublePick":
          // Consumed at the top of the "quest completed" branch in
          // submitDraft, where questRewardPicksRemaining is seeded from
          // this flag for every quest reward screen from here on.
          this.state.upgrades.questDoublePick = 1;
          return "Double Pick: quest reward screens now let you choose two options instead of one.";
        case "questCadence": {
          // Same stackable mechanic (and the same 3-questCadence cadence
          // formula in _ensureQuestForNextGuess) the regular Quest Cadence
          // round reward used to grant -- retired from that pool since
          // Quest Trial is now the only source of it.
          const next = Math.min(QUEST_CADENCE_EXTRA_GUESSES.length, Number(this.state.upgrades.questCadence || 0) + 1);
          this.state.upgrades.questCadence = next;
          return `Quest Cadence: quests now come on guesses ${questGuessList(next).join(", ")}.`;
        }
        default:
          return "";
      }
    }

    // Offers two bosses before `round`, if that round is gated by one.
    _openBossGate(round) {
      const gate = this._bossGateFor(round);
      if (!gate) return false;
      if ((this.state.bossGatesDone || []).includes(gate)) return false;
      const choices = window.CuddleQuestBook?.bossChoices?.(this.random, this.state.bossesSeen) || [];
      if (choices.length < 2) return false;
      this.state.status = "bossChoice";
      this.state.bossOffer = choices.map(choice => ({ ...choice, gate }));
      return true;
    }

    // Quick Mode: the clock ran out, so the guess is spent without a word.
    // Burns the turn (and ends the round if it was the last one) without
    // scoring or teaching anything.
    forfeitGuess() {
      if (this.state.status !== "playing") return { ok: false, error: "The round is not running." };
      if (this.state.guessesUsed >= this._effectiveMaxGuesses()) return { ok: false, error: "No guesses remain." };

      this.state.draft = [];
      this.state.guessesUsed += 1;
      this.state.history.push({
        word: "",
        feedback: [],
        shownFeedback: [],
        timedOut: true,
        scoreDelta: 0,
        yellowCount: 0,
        greenCount: 0,
        greyCount: 0,
        usedCards: [],
        replacements: 0,
        infiniteUnlocked: [],
        questId: this.state.activeQuest?.id || null,
        questComplete: false,
        earlyBonus: 0
      });
      this.state.activeQuest = null;
      this.state.lastMessage = "Out of time: that guess was lost.";

      if (this.state.guessesUsed >= this._effectiveMaxGuesses()) {
        this.state.pendingRoundEnd = {
          type: "outOfGuesses",
          secret: this.state.secret,
          score: this.state.score,
          target: this.getTarget()
        };
        this._resolvePendingRoundEnd();
      } else {
        this._ensureQuestForNextGuess();
      }
      this.save();
      return { ok: true };
    }

    chooseBoss(bossId) {
      if (this.state.status !== "bossChoice") return { ok: false, error: "No boss choice is open." };
      const chosen = (this.state.bossOffer || []).find(option => option.id === bossId);
      if (!chosen) return { ok: false, error: "That boss is not on offer." };

      this.state.boss = {
        id: chosen.id,
        title: chosen.title,
        icon: chosen.icon,
        description: chosen.description,
        turns: Number(chosen.turns) || MAX_GUESSES,
        rewardId: chosen.rewardId,
        gate: chosen.gate,
        // Hide Feedback picks its masked position once, up front, so it is
        // the same one for the whole round.
        hiddenIndex: chosen.id === "hideFeedback" ? Math.floor(this.random() * 5) : null,
        // Hidden Margins is the same idea with two masked positions instead
        // of one -- picked once, up front, distinct from each other.
        hiddenIndices: chosen.id === "hiddenMargins" ? shuffle([0, 1, 2, 3, 4], this.random).slice(0, 2) : null,
        // Quick Mode is the only boss the UI has to run a clock for.
        secondsPerGuess: chosen.id === "quickMode" ? quickModeSeconds(this.state) : null,
        // A mixed boss: one constraint per guess, and the one it curses with.
        plan: Array.isArray(chosen.plan) ? chosen.plan.slice() : undefined,
        curseId: chosen.curseId || null
      };
      this.state.bossesSeen = unique([...(this.state.bossesSeen || []), chosen.id]);
      this.state.bossOffer = [];
      this._beginRound();
      this.save();
      return { ok: true };
    }

    _removalCandidate() {
      const active = this.getActiveWords();
      const used = new Set(this.state.usedSecrets);
      const remainingRounds = THRESHOLDS.length - this.state.round;
      const candidates = LETTERS
        .filter(letter => !VOWELS.has(letter) && !this.state.removedLetters.includes(letter))
        .map(letter => {
          const frequency = active.reduce((sum, word) => sum + Number(word.includes(letter)), 0);
          const future = active.filter(word => !word.includes(letter) && !used.has(word)).length;
          return { letter, frequency, future };
        })
        .filter(item => item.frequency > 0 && item.future >= remainingRounds)
        .sort((a, b) => a.frequency - b.frequency || a.letter.localeCompare(b.letter))
        .slice(0, 10);
      if (!candidates.length) return null;
      return candidates[Math.floor(this.random() * candidates.length)].letter;
    }

    // Picks up to `count` letters for the Cull upgrade, one at a time,
    // simulating each prior pick as already removed before choosing the
    // next -- so the "future" viability check in _removalCandidate always
    // accounts for the combined removal, not just each letter alone.
    // Letters culled for good (a boss's one-fight removals don't count).
    _culledLetterCount() {
      const temporary = new Set(this.state?.boss?.tempRemovedLetters || []);
      return (this.state?.removedLetters || []).filter(letter => !temporary.has(letter)).length;
    }

    _removalCandidates(count) {
      // Never past the run's cull cap.
      count = Math.min(count, Math.max(0, CULL_CAP - this._culledLetterCount()));
      const originalRemoved = this.state.removedLetters;
      const picks = [];
      try {
        for (let i = 0; i < count; i += 1) {
          this.state.removedLetters = [...originalRemoved, ...picks];
          const letter = this._removalCandidate();
          if (!letter) break;
          picks.push(letter);
        }
      } finally {
        this.state.removedLetters = originalRemoved;
      }
      return picks;
    }

    _upgradeCatalog() {
      const choices = [
        {
          id: "extraMulligans",
          icon: "🔄",
          title: "Second Thoughts",
          description: "+1 mulligan every stage. Level 2: +2. Level 3: +3."
        },
        {
          id: "yellowPoints",
          icon: "🟨",
          title: "Golden Value",
          description: "Every yellow tile is worth 1 point more."
        },
        {
          id: "earlyRoundPoint",
          icon: "⏱️",
          title: "Quick Cuddle",
          description: "Each unused guess in the solve bonus is worth 1 point more."
        },
        {
          id: "questRefreshes",
          icon: "♻️",
          title: "Reward Refresh",
          description: "+1 free refresh on every quest reward screen. Level 2: +2. Level 3: +3."
        },
        {
          id: "questPoints",
          icon: "🏅",
          title: "Quest Value",
          description: "Every completed quest pays +10 points. Level 2: +20. Level 3: +30."
        },
        {
          id: "questReroll",
          icon: "🔄",
          title: "Quest Reroll",
          description: "Once a stage, swap your quest for a new one for free. Level 2: twice a stage. Level 3: 3 times."
        }
      ];
      // Three levels (the power registry); the third gives a whole-hand swap.
      if (this.state.upgrades.mulliganSize < 3) {
        choices.push({
          id: "mulliganSize",
          icon: "🃏",
          title: "Bigger Mulligan",
          description: "Each mulligan swaps up to 4 letters. Level 2: 5. Level 3: 5, and each mulligan draws 1 extra letter."
        });
      }
      // Quest Cadence moved to the Quest Trial boss reward -- it is no
      // longer offered from the regular round-end pool.
      const letters = this._removalCandidates(2);
      if (letters.length) {
        const list = letters.join(" & ");
        const verb = letters.length > 1 ? "They were" : "It was";
        choices.push({
          id: "removeLetter",
          key: `removeLetter:${letters.join("")}`,
          letters,
          icon: "✂️",
          title: `Cull ${list}`,
          description: `Remove ${list} from the deck and from every future answer. ${verb} drawn from the ten least-common eligible consonants.`
        });
      }
      return choices.map(choice => ({ ...choice, key: choice.key || choice.id }));
    }

    _generateUpgradeChoices() {
      return shuffle(this._upgradeCatalog(), this.random).slice(0, 3);
    }

    chooseUpgrade(choiceKey) {
      if (this.state.status !== "upgrade") return { ok: false, error: "No reward choice is open." };
      const choice = this.state.upgradeChoices.find(item => item.key === choiceKey);
      if (!choice) return { ok: false, error: "That badge isn't available." };

      switch (choice.id) {
        case "removeLetter":
          this.state.removedLetters = unique([
            ...this.state.removedLetters,
            ...(choice.letters || (choice.letter ? [choice.letter] : []))
          ]).sort();
          break;
        case "extraMulligans":
          // Second Thoughts: +3 mulligans, then +1 a level (4, then 5).
          this.state.upgrades.extraMulligans += this.state.upgrades.extraMulligans > 0 ? 1 : 3;
          break;
        case "mulliganSize":
        case "yellowPoints":
        case "earlyRoundPoint":
        case "questRefreshes":
        case "questCadence":
          this.state.upgrades[choice.id] += 1;
          break;
        case "questPoints":
          this.state.upgrades.questPoints += QUEST_POINTS_PER_PICK;
          break;
        default:
          return { ok: false, error: "Unknown badge." };
      }
      this.state.lastMessage = `${choice.title} acquired.`;

      // Score milestones are gone -- the extra rewards now come from the boss
      // rounds instead, so every upgrade pick simply advances the run.
      this._advanceRound();
      this.save();
      return { ok: true };
    }

    _advanceRound() {
      // A boss round is an interlude, not a numbered scoring round: clearing
      // the boss that gates round N drops the player into round N itself
      // rather than skipping past it.
      const justClearedGate = this.state.lastClearedBossGate;
      this.state.lastClearedBossGate = null;
      const next = justClearedGate ? this.state.round : this.state.round + 1;

      // Past the last scoring round the only thing left is the final boss.
      if (next > THRESHOLDS.length) {
        if (this._openBossGate(next)) return;
        this.state.status = "won";
        this.state.failureReason = null;
        return;
      }

      this.state.round = next;
      // Bosses gate entry to scoring rounds 4, 7, and 10.
      if (this._openBossGate(next)) return;
      this._beginRound();
    }

    getUpgradeSummary() {
      const rules = this.getRulesSummary();
      const removed = this.state.removedLetters.length ? this.state.removedLetters.join(", ") : "None";
      return [
        `Mulligans: ${rules.mulligans} × up to ${rules.mulliganSize}`,
        `Yellow value: ${rules.yellowPoints}`,
        `Early value: ${rules.earlyPoint} per unused guess`,
        `Quests on guesses: ${rules.questGuesses.join(", ")}`,
        `Quest refreshes: ${rules.questRefreshes}`,
        `Removed letters: ${removed}`
      ];
    }
  }

  /* UMT_USER_FIX_PACK_V1: ENGINE OVERRIDES START */
  // Every visible hand glyph may be reused while constructing the current word.
  CuddleGame.prototype.toggleDraft = function toggleDraftReusable(cardId) {
    if (this.state.status !== "playing") return { ok: false, error: "The round is paused." };
    const card = this.getHandCard(cardId);
    if (!card) return { ok: false, error: "That card is no longer in your hand." };
    const realLetterCount = this.state.draft.filter(Boolean).length;
    if (realLetterCount + card.glyph.length > 5) {
      return { ok: false, error: "That card would take the word past five letters." };
    }
    // One Joker per word: a second one is refused (the tile keyboard shakes,
    // see cuddle-ui.js), including tapping the same Joker card twice.
    if (card.glyph === "★"
        && this.state.draft.some(id => id && this.getHandCard(id)?.glyph === "★")) {
      return { ok: false, code: "oneJoker", error: "Only one Joker per word." };
    }
    // Fill the first tile Drag Mode left open before falling back to
    // appending at the end, so ordinary typing still reads left-to-right
    // around anything already placed by a positional drag.
    const gapIndex = this.state.draft.indexOf(null);
    if (gapIndex >= 0) this.state.draft[gapIndex] = cardId;
    else this.state.draft.push(cardId);
    this.save();
    return { ok: true };
  };

  CuddleGame.prototype.canBuildWord = function canBuildWordReusable(word, cards = this.state.hand) {
    const tokens = tokensForWord(word);
    if (!tokens) return false;
    const available = new Set((cards || []).map(card => card?.glyph).filter(Boolean));
    return tokens.every(token => available.has(token));
  };

  CuddleGame.prototype.getFeasibleWords = function getFeasibleWordsReusable(limit = 400) {
    const feasible = [];
    for (const word of this.getActiveWords()) {
      if (this.canBuildWord(word, this.state.hand)) feasible.push(word);
      if (feasible.length >= limit) break;
    }
    return feasible;
  };

  /* UMT_USER_FIX_PACK_V1: ENGINE OVERRIDES END */

  /* UMT_CUDDLE_SINGLEPLAYER_V2: ENGINE START */
  // Single-player Cuddle overrides only. Nothing in the multiplayer server or
  // shared multiplayer state is changed by this block.
  const cuddleV2OriginalHydrateState = CuddleGame.prototype._hydrateState;
  CuddleGame.prototype._hydrateState = function hydrateCuddleV2State() {
    const hadIntroFlag = Boolean(
      this.state && Object.prototype.hasOwnProperty.call(this.state, "roundIntroPending")
    );
    cuddleV2OriginalHydrateState.call(this);
    this.state.deferredRewards = [];
    this.state.buffs = { ...(this.state.buffs || {}), greyShield: 0 };
    if (Array.isArray(this.state.questRewardChoices) && window.CuddleQuestBook?.getReward) {
      this.state.questRewardChoices = this.state.questRewardChoices.map(choice => (
        window.CuddleQuestBook.getReward(choice?.id) || choice
      ));
    }
    this.state.roundIntroPending = hadIntroFlag
      ? Boolean(this.state.roundIntroPending)
      : this.state.status === "playing" && this.state.guessesUsed === 0;
  };

  const cuddleV2OriginalBeginRound = CuddleGame.prototype._beginRound;
  CuddleGame.prototype._beginRound = function beginCuddleV2Round() {
    // Clear old banked rewards before the original round setup can apply them.
    if (this.state) this.state.deferredRewards = [];
    cuddleV2OriginalBeginRound.call(this);
    this.state.deferredRewards = [];
    this.state.buffs = { ...(this.state.buffs || {}), greyShield: 0 };

    // The quest for guess one (when cadence upgrades allow it) is generated
    // only after the player dismisses the round summary.
    this.state.activeQuest = null;
    this.state.roundIntroPending = true;
    // Don't clobber what the base _beginRound already said: a boss round
    // announces its own constraint, the Free Vowel Sweep reward appends the
    // letter it just tested for free, and a banked reward (e.g. Short
    // Hand's Position Peek, applied here once the fresh secret exists --
    // see _beginRound) opens with "Banked quest rewards activated". Only
    // the plain round line is regenerated here.
    const alreadySaid = String(this.state.lastMessage || "");
    if (
      !this.isBossRound() &&
      !alreadySaid.includes("Free vowel sweep") &&
      !alreadySaid.includes("Banked quest rewards activated")
    ) {
      this.state.lastMessage = `Round ${this.state.round}: reach ${this.getTarget()} total points and solve the answer.`;
    }
  };

  CuddleGame.prototype.dismissRoundIntro = function dismissRoundIntro() {
    if (!this.state?.roundIntroPending) {
      return { ok: false, error: "The round summary is not open." };
    }
    this.state.roundIntroPending = false;
    this._ensureQuestForNextGuess();
    this.save();
    return { ok: true };
  };

  CuddleGame.prototype.getCurrentModifications = function getCurrentModifications() {
    const upgrades = this.state?.upgrades || {};
    const modifications = [];
    const extraMulligans = Number(upgrades.extraMulligans || 0);
    const biggerMulligan = Number(upgrades.mulliganSize || 0);
    const strongerYellows = Number(upgrades.yellowPoints || 0);
    const fasterSolve = Number(upgrades.earlyRoundPoint || 0);
    const rewardRefreshes = Number(upgrades.questRefreshes || 0);
    const questCadence = Number(upgrades.questCadence || 0);

    if (extraMulligans) {
      modifications.push(`+${extraMulligans} mulligan${extraMulligans === 1 ? "" : "s"} each round`);
    }
    if (biggerMulligan) {
      modifications.push(`Mulligans replace up to ${BASE_MULLIGAN_SIZE + biggerMulligan} cards`);
    }
    if (strongerYellows) {
      modifications.push(`Yellow and green tiles are worth +${strongerYellows} extra point${strongerYellows === 1 ? "" : "s"}`);
    }
    if (Number(upgrades.questPoints || 0)) {
      modifications.push(`Quests are worth ${Number(upgrades.questPoints)} points`);
    }
    if (Number(upgrades.doubleMulligans || 0)) {
      modifications.push("Every mulligan you get is doubled");
    }
    if (Number(upgrades.freeVowelSweep || 0)) {
      modifications.push("Each round opens with a free vowel sweep");
    }
    if (Number(this.state?.bossesCleared || 0)) {
      modifications.push(`Bosses beaten: ${Number(this.state.bossesCleared)}`);
    }
    if (fasterSolve) {
      modifications.push(`Early-solve bonus is +${fasterSolve} extra per unused guess`);
    }
    if (rewardRefreshes) {
      modifications.push(`${rewardRefreshes} quest reward refresh${rewardRefreshes === 1 ? "" : "es"}`);
    }
    if (questCadence) {
      modifications.push(`Quests on guesses ${questGuessList(questCadence).join(", ")}`);
    }
    if (this.state?.removedLetters?.length) {
      modifications.push(`Removed letters: ${this.state.removedLetters.join(", ")}`);
    }
    return modifications.length
      ? modifications
      : ["No run upgrades yet; base Cuddle rules are active."];
  };

  // The old Stealth Guess reward referred to a grey-score penalty that Cuddle
  // no longer uses. Keep its internal ID for save compatibility, but make the
  // effect meaningful and strictly local to the current round.
  const cuddleV2OriginalRewardEffect = CuddleGame.prototype._applyRewardEffect;
  CuddleGame.prototype._applyRewardEffect = function applyCuddleV2Reward(rewardId) {
    if (rewardId === "stealthGuess") {
      // Two: one mulligan was the weakest quest reward by far.
      const gained = this.mulliganGain(2);
      this.state.mulligansLeft = Number(this.state.mulligansLeft || 0) + gained;
      return `${gained} extra mulligans added for this round.`;
    }

    // Letter Count reports two random consonants from the counted hand
    // (not the whole hand -- revealing all five at once made this reward
    // too strong relative to the others). The card says two; this used to
    // count three.
    if (rewardId === "letterProbe") {
      const secret = String(this.state.secret || "");
      const glyphs = shuffle(
        unique(
          this.state.hand
            .filter(card => this.cardCountsTowardHandLimit(card) && card.source !== "joker")
            .map(card => glyphForLetter(card.glyph))
        ),
        this.random
      ).slice(0, 2).sort();
      if (!glyphs.length) return "There were no consonants in hand to count.";
      const parts = glyphs.map(glyph => {
        const count = secret.split("").filter(letter => letter === glyph).length;
        if (count > 0) {
          this.state.knownPresent = unique([...this.state.knownPresent, glyph]).sort();
          this.state.knownAbsent = this.state.knownAbsent.filter(letter => letter !== glyph);
        } else {
          this.state.knownAbsent = unique([...this.state.knownAbsent, glyph]).sort();
        }
        return `${glyph}×${count}`;
      });
      this._syncInfiniteCards();
      this.drawToHandLimit();
      return `Letter Count: ${parts.join(", ")}.`;
    }

    // Silly Word lifts the dictionary check for exactly one submission.
    if (rewardId === "sillyWord") {
      this.state.buffs = { ...(this.state.buffs || {}), sillyWord: 1 };
      return "Silly Word armed: your next guess does not have to be a real word.";
    }

    // Extra Letters adds three consonants ON TOP of the counted hand rather
    // than through the draw pile, which would just displace cards to stay at
    // five. source "extra" keeps them outside the limit (see
    // cardCountsTowardHandLimit) so they genuinely widen this turn.
    if (rewardId === "extraLetters") {
      // Draw WITHOUT replacement (splice each pick out of the pool, and
      // start by excluding whatever's already in hand) -- picking with
      // replacement from the full pool every time let the same consonant
      // turn up twice, adding two cards for one letter instead of three
      // genuinely different ones.
      const existing = new Set(this.state.hand.map(card => card.glyph));
      const pool = this._baseDeckGlyphs().filter(glyph => !this.isInfiniteGlyph(glyph) && !existing.has(glyph));
      const added = [];
      for (let i = 0; i < 3 && pool.length; i += 1) {
        const pickIndex = Math.floor(this.random() * pool.length);
        const glyph = pool[pickIndex];
        pool.splice(pickIndex, 1);
        const card = this._newCard(glyph, "extra");
        this.state.hand.push(card);
        added.push(glyph);
      }
      return added.length
        ? `Extra Letters: ${added.join(", ")} added for this turn.`
        : "No extra letters were available to add.";
    }

    const originalMessage = cuddleV2OriginalRewardEffect.call(this, rewardId);
    if (typeof originalMessage !== "string") return originalMessage;
    return originalMessage.replace(/and is now stays in hand/g, "and now stays in hand");
  };

  // Rewards are applied immediately in the round where they are earned. This
  // also safely migrates an older save that was paused on a banked reward.
  CuddleGame.prototype.chooseQuestReward = function chooseCuddleV2QuestReward(rewardId) {
    if (this.state.status !== "questReward") {
      return { ok: false, error: "No quest reward is open." };
    }
    if (!this.state.questRewardChoices.some(reward => reward.id === rewardId)) {
      return { ok: false, error: "That reward is not available." };
    }

    const pending = this.state.pendingRoundEnd;
    if (pending) {
      // A reward earned on the round-ending guess has nothing left to affect,
      // so it converts to the quest's point value instead -- which is zero
      // until Quest Value / Quest Head Start have been taken.
      let bonus = 0;
      if (pending.type === "solved" && !this.isBossRound()) {
        const entry = this.state.history[this.state.history.length - 1];
        const questBonus = Number(this.state.upgrades.questPoints) || 0;
        if (entry && !entry.questFinalBonus && questBonus > 0) {
          bonus = questBonus;
          entry.questFinalBonus = bonus;
          this.state.score += bonus;
          this.state.roundScore += bonus;
          pending.score = this.state.score;
        }
      }
      this.state.questRewardChoices = [];
      this.state.questRewardRefreshesLeft = 0;
      this.state.questRewardPicksRemaining = 1;
      this.state.deferredRewards = [];
      this.state.lastMessage = pending.type === "solved"
        ? (bonus
          ? `Quest completed on the solving guess: +${bonus} points instead of a carried reward.`
          : "Quest completed on the solving guess, but the round ended before a reward could be used.")
        : "The final guess ended the round, so no reward was carried forward.";
      this._resolvePendingRoundEnd();
      this.save();
      return { ok: true, message: this.state.lastMessage, questFinalBonus: bonus };
    }

    const message = this._applyRewardEffect(rewardId) || "Quest reward applied for this round.";
    this.state.lastMessage = message;

    // Double Pick (boss reward): after the first pick, stay on the reward
    // screen and let a second pick come from whatever's left, instead of
    // closing it the way a single pick always does.
    const picksRemaining = Math.max(0, Number(this.state.questRewardPicksRemaining || 1) - 1);
    const remainingChoices = this.state.questRewardChoices.filter(reward => reward.id !== rewardId);
    if (picksRemaining > 0 && remainingChoices.length > 0) {
      this.state.questRewardChoices = remainingChoices;
      this.state.questRewardPicksRemaining = picksRemaining;
      this.save();
      return { ok: true, message, picksRemaining };
    }

    this.state.questRewardChoices = [];
    this.state.questRewardRefreshesLeft = 0;
    this.state.questRewardPicksRemaining = 1;
    this.state.deferredRewards = [];
    this.state.status = "playing";
    this._ensureQuestForNextGuess();
    this.save();
    return { ok: true, message };
  };

  // If a quest completes on a round-ending guess, never open a reward
  // picker whose effect would spill into a later round. A solving guess earns
  // the quest's point value instead (zero until Quest Value / Quest Head
  // Start have been taken); an unsuccessful final guess simply ends the run
  // without carrying a reward.
  const cuddleV2OriginalSubmitDraft = CuddleGame.prototype.submitDraft;
  CuddleGame.prototype.submitDraft = function submitCuddleV2Draft() {
    const result = cuddleV2OriginalSubmitDraft.call(this);
    if (!result?.ok || !result.questComplete || !this.state.pendingRoundEnd) return result;

    const entry = this.state.history[this.state.history.length - 1];
    let bonus = 0;
    const questBonus = Number(this.state.upgrades.questPoints) || 0;
    if (result.solved && entry && !entry.questFinalBonus && questBonus > 0) {
      bonus = questBonus;
      entry.questFinalBonus = bonus;
      this.state.score += bonus;
      this.state.roundScore += bonus;
      this.state.pendingRoundEnd.score = this.state.score;
    }

    this.state.questRewardChoices = [];
    this.state.questRewardRefreshesLeft = 0;
    this.state.questRewardPicksRemaining = 1;
    this.state.deferredRewards = [];
    this.state.lastMessage += result.solved
      ? (bonus
        ? ` Quest completed on the solving guess: +${bonus} points.`
        : " Quest completed on the solving guess.")
      : " Quest completed on the final attempt, but no reward carries forward.";
    this._resolvePendingRoundEnd();
    this.save();
    return bonus ? { ...result, questFinalBonus: bonus } : result;
  };
  /* UMT_CUDDLE_SINGLEPLAYER_V2: ENGINE END */
  /* UMT_CUDDLE_REBALANCE_V3: ENGINE START */
  // Single-player Cuddle rebalance. This block deliberately touches only the
  // CuddleGame prototype; no multiplayer state, sockets, or shared powers are
  // changed here.
  const CUDDLE_V3_BOSS_TURNS = Object.freeze([2, 2, 3, 4]);
  const CUDDLE_V3_CUSTOM_REWARDS = Object.freeze([
    {
      id: "storybookStart",
      icon: "📖",
      title: "Opening Verse",
      description: "+10 points at the start of every stage. Level 2: +20. Level 3: +40.",
      max: 3
    },
    {
      id: "questSpark",
      icon: "✨",
      title: "Quest Ink",
      description: "Completed quests give +5 points more. Stacks up to three times.",
      max: 3
    },
    {
      id: "wideChoice",
      icon: "🌈",
      title: "Wide Margins",
      description: "One more card on every reward screen. Level 2: two more. Level 3: two more, and the first refresh on every reward screen is free.",
      max: 3
    },
    // Special board tiles (cuddle-points-money.js). A run starts with none:
    // each of these unlocks a kind (Bonus Squares: money and points), and
    // taking one again makes its kind turn up more often.
    {
      id: "bonusSquares",
      icon: "💰",
      title: "Money & Point Squares",
      tier: "common",
      description: "Money and point squares on the board: a green or yellow on one pays money or points. Level 2: one more square a stage. Level 3: two more.",
      max: 3
    },
    {
      id: "treasureMap",
      icon: "🗺️",
      title: "More Squares",
      tier: "rare",
      description: "One more square on the board every stage, of any kind you've unlocked. Level 2: two more. Level 3: four more.",
      max: 3
    },
    {
      id: "mulliganTiles",
      icon: "🔄",
      title: "Mulligan Squares",
      tier: "common",
      description: "Mulligan squares: a green or yellow on one gives +1 mulligan.",
      max: 3
    },
    {
      id: "jokerTiles",
      icon: "🃏",
      title: "Joker Squares",
      tier: "rare",
      description: "Joker squares: a green or yellow on one gives +1 Joker card.",
      max: 3
    },
    {
      id: "oracleTiles",
      icon: "🔮",
      title: "Oracle Squares",
      tier: "epic",
      description: "Oracle squares: a green or yellow on one places a letter.",
      max: 3
    }
  ]);
  const CUDDLE_V3_SYNERGIES = Object.freeze([
    {
      id: "goldenTempo",
      icon: "⚡",
      title: "Golden Tempo",
      description: "Colour Surge or Richer Colours + Early Finish: every solved stage gives +20 points."
    },
    {
      id: "questBinding",
      icon: "🔗",
      title: "Quest Binding",
      description: "Quest Value + Quest Ink: completed quests give another +5 points."
    },
    {
      id: "illustratedStart",
      icon: "🌟",
      title: "Illustrated Start",
      description: "Opening Verse + Margin Note: stages open with another +5 points."
    },
    {
      id: "endlessMargins",
      icon: "🖋️",
      title: "Endless Margins",
      description: "Wide Margins + Reward Refresh: quest reward screens show one extra option."
    }
  ]);

  function cuddleV3RewardDefinition(id) {
    return CUDDLE_V3_CUSTOM_REWARDS.find(item => item.id === id) || null;
  }
  // Exposed on the prototype so a later layer (Reward Echo, appended at the
  // very end of the file) can look up a custom reward's stacking cap
  // without needing its own copy of CUDDLE_V3_CUSTOM_REWARDS -- that array
  // is private to this closure otherwise.
  CuddleGame.prototype._cuddleV3RewardDefinition = function lookupCuddleV3RewardDefinition(id) {
    return cuddleV3RewardDefinition(id);
  };
  function cuddleV3SynergyDefinition(id) {
    return CUDDLE_V3_SYNERGIES.find(item => item.id === id) || null;
  }
  // openingClue (Margin Note) used to live in CUDDLE_V3_CUSTOM_REWARDS and
  // get stacked by repeatedly picking it as a round reward; it's now a
  // one-shot Hidden Margins boss reward instead, granted at most once, but
  // still consumed the same way at the start of every scoring round (see
  // beginCuddleV3Round). cuddleV3EnsureState rebuilds cuddleBonuses from
  // this SAME whitelist every call, so it has to know this key survives
  // too, or the value _applyBossReward just set gets silently wiped the
  // moment the next round begins and re-normalizes state.
  const CUDDLE_V3_BOSS_ONLY_BONUS_CAPS = Object.freeze({ openingClue: 1 });
  function cuddleV3EnsureState(game) {
    const state = game?.state;
    if (!state) return null;
    const savedBonuses = state.cuddleBonuses && typeof state.cuddleBonuses === "object"
      ? state.cuddleBonuses
      : {};
    // Second Draft (mulliganEcho) and the Second Edition synergy it could
    // unlock both just gave +1 mulligan/round -- the same effect as Second
    // Thoughts (extraMulligans) -- so they're folded into that single
    // reward now. Neither key is in CUDDLE_V3_CUSTOM_REWARDS/
    // CUDDLE_V3_SYNERGIES any more, so a save that already earned them
    // gets that value migrated into extraMulligans here, once, before the
    // rebuild below would otherwise silently drop it.
    const legacyMulliganEcho = Math.max(0, Math.floor(Number(savedBonuses.mulliganEcho) || 0));
    const legacySecondEdition = Array.isArray(state.rewardSynergies)
      && state.rewardSynergies.includes("secondEdition") ? 1 : 0;
    if (legacyMulliganEcho || legacySecondEdition) {
      state.upgrades = state.upgrades || {};
      state.upgrades.extraMulligans = Number(state.upgrades.extraMulligans || 0)
        + legacyMulliganEcho + legacySecondEdition;
    }
    state.cuddleBonuses = {};
    CUDDLE_V3_CUSTOM_REWARDS.forEach(definition => {
      const value = Math.max(0, Math.floor(Number(savedBonuses[definition.id]) || 0));
      state.cuddleBonuses[definition.id] = Math.min(definition.max, value);
    });
    Object.entries(CUDDLE_V3_BOSS_ONLY_BONUS_CAPS).forEach(([id, max]) => {
      const value = Math.max(0, Math.floor(Number(savedBonuses[id]) || 0));
      state.cuddleBonuses[id] = Math.min(max, value);
    });
    state.rewardSynergies = unique(
      (Array.isArray(state.rewardSynergies) ? state.rewardSynergies : [])
        .filter(id => Boolean(cuddleV3SynergyDefinition(id)))
    );
    state.rewardBookHistory = (Array.isArray(state.rewardBookHistory) ? state.rewardBookHistory : [])
      .filter(item => item && typeof item === "object")
      // Kept long enough to hold a whole run: the progression tree lights
      // every node from this ledger, so trimming it would un-light early picks.
      .slice(-200);
    state.bossRewardHistory = (Array.isArray(state.bossRewardHistory) ? state.bossRewardHistory : [])
      .filter(item => item && typeof item === "object")
      .slice(-12);
    state.bossRewardNotice = state.bossRewardNotice && typeof state.bossRewardNotice === "object"
      ? state.bossRewardNotice
      : null;
    state.synergyNotice = state.synergyNotice && typeof state.synergyNotice === "object"
      ? state.synergyNotice
      : null;
    state.burdenNotice = state.burdenNotice && typeof state.burdenNotice === "object"
      ? state.burdenNotice
      : null;
    const sourceKinds = state.mysteryGlyphKinds && typeof state.mysteryGlyphKinds === "object"
      && !Array.isArray(state.mysteryGlyphKinds)
      ? state.mysteryGlyphKinds
      : {};
    const kinds = {};
    Object.entries(sourceKinds).forEach(([glyph, kind]) => {
      const normalized = glyphForLetter(glyph);
      if (!/^[A-Z]$/.test(normalized)) return;
      kinds[normalized] = ["blue", "purple", "unknown"].includes(kind) ? kind : "unknown";
    });
    (Array.isArray(state.unknownGlyphs) ? state.unknownGlyphs : []).forEach(glyph => {
      const normalized = glyphForLetter(glyph);
      if (/^[A-Z]$/.test(normalized) && !kinds[normalized]) kinds[normalized] = "unknown";
    });
    state.mysteryGlyphKinds = kinds;
    state.unknownGlyphs = Object.keys(kinds).sort();
    return state;
  }
  function cuddleV3BossStage(gate, bossesCleared = 0) {
    const explicit = {
      "before-3": 1,
      "before-7": 2,
      "before-10": 3,
      final: 4
    }[gate];
    if (explicit) return explicit;
    return Math.max(1, Math.min(4, Number(bossesCleared || 0) + 1));
  }
  // Boss descriptions in the same systematic form as stage challenges:
  // which guesses, then what happens (the shared constraint list's words).
  function cuddleV3BossDescription(id, turns, stage = 1) {
    const count = Math.max(1, Number(turns) || 1);
    const range = (n) => (n <= 1 ? "Guess 1" : `Guesses 1–${n}`);
    const text = (cid) => {
      const value = window.CuddleQuestBook?.getConstraint?.(cid)?.text || "";
      return value.charAt(0).toUpperCase() + value.slice(1);
    };
    switch (id) {
      case "countOnly":
      case "delayedFeedback":
      case "hiddenMargins":
      case "blueMode":
      case "fakeFeedback":
      case "arrowMode":
        return `${range(count)}: ${text(id)}`;
      case "hideFeedback":
        return `${range(count)}: One marked tile shows no colour.`;
      case "quickMode":
        return "Every guess: 60 seconds (45 on Hard), or it's lost.";
      case "shortHand":
        return "Whole fight: 1 consonant fewer in your hand (2 on Hard); only 5 guesses.";
      case "noMulligans": {
        // One mulligan in the opening guesses only, one guess per world
        // (see _steadyHandTurns, which reads the same stage).
        const locked = Math.max(1, Math.min(3, Number(stage) || 1));
        return `${range(locked)}: at most one mulligan per guess.`;
      }
      case "questTrial":
        return `Every guess: a quest; miss one and lose $${QUEST_TRIAL_PENALTY}.`;
      case "presetWordsTrial":
        // Mirrors setupPresetWordsBoss.
        return "Whole fight: the answer is one of 10 words shown; only 3 guesses.";
      case "questEndurance":
        return "Every guess: a quest; miss one, hold 1 fewer card for your next guess.";
      case "letterDemand":
        return `${range(count)}: your word must use the letter shown beside it (you're handed a card of it).`;
      case "letterBan":
        return `${range(count)}: your word may not use the letter shown beside it (a new one each guess).`;
      case "wordChain":
        return `Guesses 2–${count}: start with one of the letters shown beside the guess (the last two consonants of the word before; Y doesn't count).`;
      case "lockedIn":
        return `${count <= 2 ? "Guess 2" : `Guesses 2–${count}`}: keep every green in place and use every yellow (guess 1 has nothing to hold to).`;
      default:
        return `${range(count)}: boss power active.`;
    }
  }

  function cuddleV3RetimeBoss(option, stage) {
    const turns = CUDDLE_V3_BOSS_TURNS[Math.max(0, Math.min(3, stage - 1))];
    const reward = option?.reward ? { ...option.reward } : option?.reward;
    if (reward?.id === "cullRare") {
      reward.description = "3 rare letters are gone for good: out of your deck and out of every answer.";
    }
    if (Array.isArray(option?.plan)) {
      const plan = option.plan.slice(0, Math.max(2, turns));
      return {
        ...option,
        plan,
        turns: plan.length,
        stage,
        description: window.CuddleQuestBook?.mixedBossDescription?.(plan) || option.description,
        reward
      };
    }
    // Word Chain's first guess has nothing to chain from, so one extra
    // guess keeps its real chained guesses at the gate's count.
    // Locked In is the same: the first guess shows nothing to hold to.
    const ownTurns = option?.id === "wordChain" || option?.id === "lockedIn" ? turns + 1 : turns;
    return {
      ...option,
      turns: ownTurns,
      stage,
      description: cuddleV3BossDescription(option?.id, ownTurns, stage),
      reward
    };
  }
  // The reward pairs were retired for the schools (cuddle-schools.js): none
  // pays out any more, even in a save that unlocked one.
  function cuddleV3HasSynergy(_game, _id) {
    return false;
  }
  function cuddleV3SynergyIsActive(game, id) {
    const upgrades = game?.state?.upgrades || {};
    const bonuses = game?.state?.cuddleBonuses || {};
    switch (id) {
      case "goldenTempo":
        // Golden Value (yellowPoints) is no longer offered on its own, so a
        // colour reward here is Colour Surge or Richer Colours.
        return (Number(upgrades.yellowPoints || 0) > 0 || Number(upgrades.greenOnlyPoints || 0) > 0)
          && Number(upgrades.earlyRoundPoint || 0) > 0;
      case "questBinding":
        return Number(upgrades.questPoints || 0) >= 5 && Number(bonuses.questSpark || 0) > 0;
      case "illustratedStart":
        return Number(bonuses.storybookStart || 0) > 0 && Number(bonuses.openingClue || 0) > 0;
      case "endlessMargins":
        return Number(bonuses.wideChoice || 0) > 0 && Number(upgrades.questRefreshes || 0) > 0;
      default:
        return false;
    }
  }
  function cuddleV3RefreshSynergies(game, announce = false) {
    const state = cuddleV3EnsureState(game);
    if (!state) return [];
    const owned = new Set(state.rewardSynergies);
    // Retired (see cuddleV3HasSynergy): nothing unlocks any more.
    const unlocked = [];
    unlocked.forEach(definition => owned.add(definition.id));
    state.rewardSynergies = [...owned];
    if (announce && unlocked.length) {
      state.synergyNotice = {
        icon: "✨",
        title: unlocked.length === 1 ? "Bonus combination unlocked" : "Bonus combinations unlocked",
        message: unlocked.map(item => `${item.icon} ${item.title}: ${item.description}`).join(" ")
      };
    }
    return unlocked;
  }
  function cuddleV3RecordReward(game, choice, kind = "round") {
    const state = cuddleV3EnsureState(game);
    if (!state || !choice) return;
    state.rewardBookHistory.push({
      id: choice.id || choice.rewardId || "reward",
      icon: choice.icon || "✨",
      title: choice.title || "Reward",
      description: choice.description || "",
      kind,
      round: Number(state.round || 1)
    });
    state.rewardBookHistory = state.rewardBookHistory.slice(-200);
  }
  function cuddleV3NormalizeUpgradeChoice(choice) {
    if (!choice || choice.id !== "removeLetter") return choice;
    const letter = (choice.letters || (choice.letter ? [choice.letter] : []))[0];
    if (!letter) return choice;
    return {
      ...choice,
      key: `removeLetter:${letter}`,
      letter,
      letters: [letter],
      title: `Cull ${letter}`,
      description: `Remove ${letter} from the deck and from every future answer. It was drawn from the ten least-common eligible consonants.`
    };
  }
  function cuddleV3ExpandQuestChoices(game) {
    const state = cuddleV3EnsureState(game);
    if (!state || state.status !== "questReward" || !cuddleV3HasSynergy(game, "endlessMargins")) return;
    const choices = Array.isArray(state.questRewardChoices) ? state.questRewardChoices.slice() : [];
    const seen = new Set(choices.map(item => item?.id).filter(Boolean));
    const pool = window.CuddleQuestBook?.rewardChoices?.(6, game.random) || [];
    for (const reward of pool) {
      if (!reward?.id || seen.has(reward.id)) continue;
      choices.push(reward);
      seen.add(reward.id);
      if (choices.length >= 4) break;
    }
    state.questRewardChoices = choices.slice(0, 4);
  }
  function cuddleV3MysteriesForGuess(game, word, feedback) {
    const result = {};
    const boss = game?.state?.boss;
    if (!boss || !game._bossActive()) return result;
    // Only the tiles in the effect's span are withheld or lied about (see
    // maskSpanFor); every other tile in the row tells the truth, so only
    // the letters sitting on span tiles become mysteries. Marking the whole
    // word used to put an honestly-grey letter on "?" too.
    const span = typeof game.maskSpanPreview === "function" ? game.maskSpanPreview() : null;
    const spanIndices = span && Array.isArray(span.indices) && span.indices.length ? span.indices : null;
    const markAll = kind => word.split("").forEach((letter, index) => {
      if (spanIndices && !spanIndices.includes(index)) return;
      result[glyphForLetter(letter)] = kind;
    });
    switch (boss.id) {
      case "countOnly":
      case "delayedFeedback":
        markAll("unknown");
        break;
      case "hideFeedback": {
        const index = Number(boss.hiddenIndex);
        if (Number.isInteger(index) && index >= 0 && index < word.length) {
          result[glyphForLetter(word[index])] = "unknown";
        }
        break;
      }
      case "hiddenMargins": {
        (Array.isArray(boss.hiddenIndices) ? boss.hiddenIndices : []).forEach(index => {
          if (Number.isInteger(index) && index >= 0 && index < word.length) {
            result[glyphForLetter(word[index])] = "unknown";
          }
        });
        break;
      }
      case "blueMode":
        word.split("").forEach((letter, index) => {
          if (feedback[index] === "green" || feedback[index] === "yellow") {
            result[glyphForLetter(letter)] = "blue";
          }
        });
        break;
      case "fakeFeedback":
        markAll("purple");
        break;
      case "arrowMode":
        // A dash teaches green; an arrow leaves the letter's colour unknown.
        word.split("").forEach((letter, index) => {
          if (spanIndices && !spanIndices.includes(index)) return;
          if (feedback[index] !== "green") result[glyphForLetter(letter)] = "unknown";
        });
        break;
      default:
        break;
    }
    return result;
  }

  // Keep the source metadata truthful even before a stage-specific boss offer
  // is created. The offer itself is retimed below for stages 1-4.
  if (window.CuddleQuestBook) {
    const deepCull = window.CuddleQuestBook.BOSS_REWARDS?.find(item => item.id === "cullRare");
    if (deepCull) deepCull.description = "Remove three rare letters from the deck and from every future answer.";
    (window.CuddleQuestBook.BOSSES || []).forEach(boss => {
      boss.turns = 2;
      boss.description = cuddleV3BossDescription(boss.id, 2);
    });
  }

  const cuddleV3OriginalHydrateState = CuddleGame.prototype._hydrateState;
  CuddleGame.prototype._hydrateState = function hydrateCuddleV3State() {
    const hadMysteryMap = Boolean(
      this.state?.mysteryGlyphKinds
      && typeof this.state.mysteryGlyphKinds === "object"
      && !Array.isArray(this.state.mysteryGlyphKinds)
    );
    cuddleV3OriginalHydrateState.call(this);
    const state = cuddleV3EnsureState(this);
    if (!state) return;

    // A save paused at the old nine-round final gate becomes the new third
    // gate, so existing progress continues into rounds 10-12 instead of ending
    // early under the expanded campaign.
    const oldFinal = Number(state.round || 0) <= 9 && Number(state.bossesCleared || 0) <= 2;
    if (oldFinal && state.boss?.gate === "final") {
      state.round = 10;
      state.boss.gate = "before-10";
      state.bossGatesDone = (state.bossGatesDone || []).filter(gate => gate !== "final");
    }
    if (oldFinal && state.status === "bossChoice" && (state.bossOffer || []).some(item => item.gate === "final")) {
      state.round = 10;
      state.bossOffer = state.bossOffer.map(item => ({ ...item, gate: "before-10" }));
      state.bossGatesDone = (state.bossGatesDone || []).filter(gate => gate !== "final");
    }
    if (state.boss) {
      const stage = cuddleV3BossStage(state.boss.gate, Math.max(0, Number(state.bossesCleared || 1) - 1));
      state.boss = cuddleV3RetimeBoss(state.boss, stage);
      state.boss.secondsPerGuess = state.boss.id === "quickMode" ? quickModeSeconds(state) : null;
    }
    if (Array.isArray(state.bossOffer)) {
      state.bossOffer = state.bossOffer.map(item => (
        cuddleV3RetimeBoss(item, cuddleV3BossStage(item.gate, state.bossesCleared))
      ));
    }
    state.upgradeChoices = (state.upgradeChoices || []).map(cuddleV3NormalizeUpgradeChoice);

    // Recover unresolved blue, purple, and question-mark cards from saves made
    // before mystery kinds were persisted.
    if (!hadMysteryMap && state.boss) {
      const kinds = { ...state.mysteryGlyphKinds };
      (state.history || []).forEach(entry => {
        const word = String(entry?.word || "");
        const shown = Array.isArray(entry?.shownFeedback) ? entry.shownFeedback : [];
        word.split("").forEach((letter, index) => {
          const glyph = glyphForLetter(letter);
          const lied = entry?.fakeFeedback && (!Array.isArray(entry.maskedIndices) || entry.maskedIndices.includes(index));
          if (lied) kinds[glyph] = "purple";
          else if (shown[index] === "blue") kinds[glyph] = "blue";
          else if (shown[index] === "unknown") kinds[glyph] = "unknown";
        });
      });
      state.mysteryGlyphKinds = kinds;
      state.unknownGlyphs = Object.keys(kinds).sort();
    }
    state.infiniteGlyphs = unique([
      ...ALWAYS_AVAILABLE_VOWELS,
      ...(state.infiniteGlyphs || []),
      ...state.unknownGlyphs
    ]).sort();
    cuddleV3RefreshSynergies(this, false);
    this._syncInfiniteCards();
    if (["playing", "questReward"].includes(state.status)
        && this.getCountedHandSize() < this.getHandLimit()) {
      this.drawToHandLimit();
    }
  };

  // Second Draft (mulliganEcho) and the Second Edition synergy it could
  // unlock used to add on top of the base getMulliganAllowance here, but
  // they gave the exact same +1-mulligan-per-round effect as Second
  // Thoughts (extraMulligans) -- folded into that single reward now, so
  // getMulliganAllowance needs no V3 override; the base implementation
  // (which already reads extraMulligans) is the whole story.

  const cuddleV3OriginalBeginRound = CuddleGame.prototype._beginRound;
  CuddleGame.prototype._beginRound = function beginCuddleV3Round() {
    cuddleV3EnsureState(this);
    cuddleV3OriginalBeginRound.call(this);
    const state = cuddleV3EnsureState(this);
    state.mysteryGlyphKinds = {};
    state.unknownGlyphs = [];
    state.roundOpeningPoints = 0;
    // Opening Verse and Margin Note work in every stage, boss fights included.
    const notes = [];
    // 10, 20, then 35 at level 3 (the power registry, cuddle-skill-tree.js).
    const verse = Math.max(0, Math.min(3, Math.floor(Number(state.cuddleBonuses.storybookStart || 0))));
    const openingPoints = [0, 10, 16, 30][verse]
      + (cuddleV3HasSynergy(this, "illustratedStart") ? 5 : 0);
    if (openingPoints > 0) {
      state.score += openingPoints;
      state.roundScore += openingPoints;
      // Granted outright at the start of the stage, not earned by a guess,
      // so it is banked immediately -- see bankedScore() below.
      state.roundOpeningPoints = openingPoints;
      notes.push(`Opening scripts added +${openingPoints} points.`);
    }
    const clues = Number(state.cuddleBonuses.openingClue || 0);
    for (let index = 0; index < clues; index += 1) {
      const message = this._applyOpeningClue();
      if (message) notes.push(message);
    }
    if (notes.length) state.lastMessage = `${state.lastMessage} ${notes.join(" ")}`.trim();
  };

  // The one "points so far" figure every display reads: the header's points
  // counter and its "Next boss: X/Y" line used to disagree mid-round, one
  // holding back the round's points until it banked and the other counting
  // them straight away. While a round is live, points earned by its guesses
  // are still provisional (a no-money stage can void them) and are held
  // back; points GRANTED at the stage's start (Opening Verse) are not
  // provisional and count immediately.
  // A stage's points already shown as banked before its cash-out: a
  // stage-start grant (Opening Verse) and what a guess paid on the spot
  // (points squares, quest bonuses: entry.umtInstantShown, set by
  // cuddle-money-mode.js). The cash-out leaves these out.
  CuddleGame.prototype.stageShownPoints = function stageShownPoints() {
    const state = this.state || {};
    const instant = (Array.isArray(state.history) ? state.history : [])
      .reduce((total, entry) => total + Math.max(0, Number(entry && entry.umtInstantShown) || 0), 0);
    return (Number(state.roundOpeningPoints) || 0) + instant;
  };

  CuddleGame.prototype.bankedScore = function bankedScore() {
    const state = this.state || {};
    const score = Number(state.score) || 0;
    // A quest reward pick is still mid-stage: counting the stage's points
    // there made the header jump up, then drop back once it closed. And a
    // solved stage waits for its cash-out: the header used to jump to the
    // total before the cash-out had even shown.
    const held = window.CuddleMoneyMode && typeof window.CuddleMoneyMode.heldPoints === "function"
      ? window.CuddleMoneyMode.heldPoints(this) : null;
    if (held != null) return Math.max(0, held);
    const live = state.status === "playing" || state.status === "questReward" || Boolean(state.pendingRoundEnd);
    if (!live) return Math.max(0, score);
    // Unclamped: a stage running at a loss shows it at the cash-out too,
    // not guess by guess.
    const provisional = (Number(state.roundScore) || 0) - this.stageShownPoints();
    return Math.max(0, score - provisional);
  };

  const cuddleV3OriginalOpenBossGate = CuddleGame.prototype._openBossGate;
  CuddleGame.prototype._openBossGate = function openCuddleV3BossGate(round) {
    const opened = cuddleV3OriginalOpenBossGate.call(this, round);
    if (!opened) return false;
    const stage = cuddleV3BossStage(this.state.bossOffer?.[0]?.gate, this.state.bossesCleared);
    this.state.bossOffer = (this.state.bossOffer || []).map(option => cuddleV3RetimeBoss(option, stage));
    return true;
  };

  const cuddleV3OriginalChooseBoss = CuddleGame.prototype.chooseBoss;
  CuddleGame.prototype.chooseBoss = function chooseCuddleV3Boss(bossId) {
    const result = cuddleV3OriginalChooseBoss.call(this, bossId);
    if (result?.ok && this.state?.boss) {
      const stage = cuddleV3BossStage(this.state.boss.gate, Math.max(0, Number(this.state.bossesCleared || 0)));
      this.state.boss = cuddleV3RetimeBoss(this.state.boss, stage);
      this.state.boss.secondsPerGuess = this.state.boss.id === "quickMode" ? quickModeSeconds(this.state) : null;
      this.save();
    }
    return result;
  };

  const cuddleV3OriginalApplyBossReward = CuddleGame.prototype._applyBossReward;
  CuddleGame.prototype._applyBossReward = function applyCuddleV3BossReward(rewardId) {
    if (rewardId !== "cullRare") return cuddleV3OriginalApplyBossReward.call(this, rewardId);
    const letters = this._removalCandidates(DEEP_CULL_LETTERS);
    if (!letters.length) return "No letters were safe to remove.";
    this.state.removedLetters = unique([...this.state.removedLetters, ...letters]).sort();
    return `Deep Cull removed ${letters.join(", ")}.`;
  };

  // Bosses grant only their own displayed reward. The ordinary post-round
  // upgrade screen is intentionally skipped after a boss.
  CuddleGame.prototype._clearBoss = function clearCuddleV3Boss() {
    const state = cuddleV3EnsureState(this);
    const boss = state?.boss;
    if (!boss) return;
    const finalBoss = boss.gate === "final";
    // Short Hand's ten letters were only ever removed "for this round" --
    // put them back now that the round is actually over, without disturbing
    // any permanent removal (e.g. Deep Cull) sitting alongside them.
    if (boss.tempRemovedLetters?.length) {
      const temp = new Set(boss.tempRemovedLetters);
      state.removedLetters = (state.removedLetters || []).filter(letter => !temp.has(letter));
    }
    state.boss = null;
    state.bossesCleared = Number(state.bossesCleared || 0) + 1;
    state.unknownGlyphs = [];
    state.mysteryGlyphKinds = {};
    state.infiniteGlyphs = [...ALWAYS_AVAILABLE_VOWELS];
    state.bossGatesDone = unique([...(state.bossGatesDone || []), boss.gate].filter(Boolean));
    state.lastClearedBossGate = boss.gate || null;

    // The final boss ends the run, so it grants no reward: nothing follows
    // it for a power to act on.
    if (finalBoss) {
      state.status = "won";
      state.failureReason = null;
      state.lastMessage = `You beat the final boss: ${boss.title}.`;
      this.save();
      return;
    }

    // A beaten boss no longer hands over a reward of its own: the player
    // picks one of three Legendary rewards instead -- the only place a
    // Legendary can come from. The offer can't be refreshed.
    const legendary = window.CuddleEconomyRarityV8?.legendaryChoices?.(
      this, 3, `${window.CuddleSeed ? window.CuddleSeed.text(state) : (state.runId || "run")}:${state.bossesCleared}:legendary`
    ) || [];
    if (legendary.length) {
      state.status = "upgrade";
      state.upgradePhase = "round";
      state.upgradeMilestone = null;
      state.upgradeChoices = legendary;
      state.waystoneOffer = true;
      state.legendaryOffer = true;
      state.lastMessage = `${boss.title || "Boss"} defeated. Choose a legendary reward.`;
      this.save();
      return;
    }

    this._advanceRound();
  };

  const cuddleV3OriginalUpgradeCatalog = CuddleGame.prototype._upgradeCatalog;
  CuddleGame.prototype._upgradeCatalog = function cuddleV3UpgradeCatalog() {
    const state = cuddleV3EnsureState(this);
    const base = cuddleV3OriginalUpgradeCatalog.call(this)
      .map(cuddleV3NormalizeUpgradeChoice)
      .filter(Boolean);
    const extras = CUDDLE_V3_CUSTOM_REWARDS
      .filter(definition => Number(state.cuddleBonuses[definition.id] || 0) < definition.max)
      .map(definition => ({ ...definition, key: definition.id }));
    return [...base, ...extras];
  };
  CuddleGame.prototype._generateUpgradeChoices = function generateCuddleV3UpgradeChoices() {
    const state = cuddleV3EnsureState(this);
    const count = 3 + Math.min(2, Number(state.cuddleBonuses.wideChoice || 0));
    return shuffle(this._upgradeCatalog(), this.random).slice(0, count);
  };
  // Mutates state for one _upgradeCatalog() choice. Split out of
  // chooseUpgrade so money-mode's hard-difficulty starting bonus (a normal
  // reward instead of a boss reward, see cuddle-money-mode.js) can apply a
  // choice from the same catalog without needing state.status === "upgrade"
  // or a matching state.upgradeChoices entry.
  CuddleGame.prototype._applyUpgradeChoice = function applyCuddleV3UpgradeChoice(choice) {
    const state = cuddleV3EnsureState(this);
    const custom = cuddleV3RewardDefinition(choice.id);
    if (custom) {
      const current = Number(state.cuddleBonuses[custom.id] || 0);
      if (current >= custom.max) return { ok: false, error: "That reward is already fully upgraded." };
      state.cuddleBonuses[custom.id] = current + 1;
      return { ok: true };
    }
    switch (choice.id) {
      case "removeLetter": {
        const letter = (choice.letters || (choice.letter ? [choice.letter] : []))[0];
        if (!letter) return { ok: false, error: "No removable letter was attached to that reward." };
        state.removedLetters = unique([...state.removedLetters, letter]).sort();
        return { ok: true };
      }
      case "extraMulligans":
        // Second Thoughts: +3, then +1 a level (level 3's +1 is taken back
        // by cuddle-powers.js: 3, 4, 4).
        state.upgrades.extraMulligans = Number(state.upgrades.extraMulligans || 0) + (Number(state.upgrades.extraMulligans || 0) > 0 ? 1 : 3);
        return { ok: true };
      case "mulliganSize":
      case "yellowPoints":
      case "earlyRoundPoint":
      case "questRefreshes":
      case "questCadence":
        state.upgrades[choice.id] = Number(state.upgrades[choice.id] || 0) + 1;
        return { ok: true };
      case "questPoints":
        state.upgrades.questPoints = Number(state.upgrades.questPoints || 0) + QUEST_POINTS_PER_PICK;
        return { ok: true };
      case "questReroll":
        // A level (up to 3), refilled to that many free rerolls every stage
        // (cuddle-powers.js).
        state.upgrades.questReroll = Math.min(3, Number(state.upgrades.questReroll || 0) + 1);
        this._applyRewardEffect("questReroll");
        return { ok: true };
      default:
        return { ok: false, error: "Unknown badge." };
    }
  };

  // _applyUpgradeChoice above only understands the base V3 catalog ids --
  // later layers (the hard-mode balance-refresh rewards, campaign's Theme
  // Sense, any future one) each special-case their OWN ids directly inside
  // their own chooseUpgrade wrapper and fall back to the chain otherwise, so
  // there is no single switch anywhere that covers every possible catalog
  // entry. A caller outside the normal upgrade screen (money-mode's hard
  // difficulty Starting Bonus, or a branch-map event) that wants to apply
  // ONE arbitrary choice from _upgradeCatalog() can't safely call
  // _applyUpgradeChoice for that reason -- an id from one of those other
  // layers would fall through to "Unknown upgrade." and leave the caller's
  // screen stuck open forever. This instead puppets state just long enough
  // for the REAL, fully layered chooseUpgrade to run (so every layer's own
  // special-casing applies exactly as it would from a real pick), with
  // _advanceRound stubbed out for that one call since none of these callers
  // want an actual round transition as a side effect.
  CuddleGame.prototype._grantUpgradeChoice = function grantCuddleUpgradeChoiceOutOfBand(choice) {
    const state = this.state;
    const key = choice.key || choice.id;
    const savedStatus = state.status;
    const savedChoices = state.upgradeChoices;
    const savedPhase = state.upgradePhase;
    const savedMilestone = state.upgradeMilestone;
    state.status = "upgrade";
    state.upgradeChoices = [{ ...choice, key }];
    state.upgradePhase = null;
    const hadOwnAdvance = Object.prototype.hasOwnProperty.call(this, "_advanceRound");
    const previousOwnAdvance = this._advanceRound;
    this._advanceRound = function noAdvanceWhileGrantingUpgrade() {};
    let result;
    try {
      result = this.chooseUpgrade(key);
    } finally {
      if (hadOwnAdvance) this._advanceRound = previousOwnAdvance;
      else delete this._advanceRound;
    }
    // On success, chooseUpgrade already cleared upgradeChoices/upgradePhase
    // itself -- but with _advanceRound stubbed out, nothing ever moved
    // state.status past "upgrade", so it's left dangling on a screen with no
    // choices left to show. Every caller of this method manages state.status
    // itself around the call (or doesn't want it touched at all), so restore
    // the screen exactly as it was before, win or lose.
    state.status = savedStatus;
    state.upgradeChoices = savedChoices;
    state.upgradePhase = savedPhase;
    state.upgradeMilestone = savedMilestone;
    return result || { ok: false, error: "Unknown badge." };
  };

  CuddleGame.prototype.chooseUpgrade = function chooseCuddleV3Upgrade(choiceKey) {
    const state = cuddleV3EnsureState(this);
    if (state.status !== "upgrade") return { ok: false, error: "No reward choice is open." };
    const choice = (state.upgradeChoices || []).find(item => item.key === choiceKey);
    if (!choice) return { ok: false, error: "That badge isn't available." };

    const applied = this._applyUpgradeChoice(choice);
    if (!applied.ok) return applied;

    cuddleV3RecordReward(this, choice, "round");
    const unlocked = cuddleV3RefreshSynergies(this, true);
    state.lastMessage = `${choice.title} acquired.${unlocked.length ? ` ${unlocked.map(item => item.title).join(" + ")} unlocked.` : ""}`;
    state.upgradeChoices = [];
    state.upgradePhase = null;
    state.upgradeMilestone = null;
    this._advanceRound();
    this.save();
    return { ok: true, synergies: unlocked.map(item => item.id) };
  };

  // Card status must use only feedback the player was actually allowed to
  // learn. Reading true hidden feedback here would leak boss information.
  CuddleGame.prototype.getCardKnowledgeStatus = function getCuddleV3CardKnowledgeStatus(cardOrGlyph) {
    const glyph = typeof cardOrGlyph === "string" ? cardOrGlyph : cardOrGlyph?.glyph;
    if (!glyph) return "unused";
    const letter = glyphForLetter(glyph);
    if ((this.state.revealedPositions || []).includes(letter)) return "green";
    let sawYellow = false;
    for (const entry of this.state.history || []) {
      if (entry?.fakeFeedback) continue;
      const word = String(entry?.word || "");
      const shown = Array.isArray(entry?.shownFeedback) ? entry.shownFeedback : entry?.feedback || [];
      for (let index = 0; index < word.length; index += 1) {
        if (word[index] !== letter) continue;
        if (shown[index] === "green") return "green";
        if (shown[index] === "yellow" || shown[index] === "blue") sawYellow = true;
      }
    }
    if (sawYellow || (this.state.knownPresent || []).includes(letter)) return "yellow";
    if ((this.state.knownAbsent || []).includes(letter)) return "red";
    return "unused";
  };

  const cuddleV3OriginalSyncInfiniteCards = CuddleGame.prototype._syncInfiniteCards;
  CuddleGame.prototype._syncInfiniteCards = function syncCuddleV3InfiniteCards() {
    const state = cuddleV3EnsureState(this);
    if (!state) return cuddleV3OriginalSyncInfiniteCards.call(this);
    const durable = new Set([
      ...ALWAYS_AVAILABLE_VOWELS,
      ...(state.knownPresent || []),
      ...(state.revealedPositions || []).filter(Boolean).map(glyphForLetter),
      ...(state.unknownGlyphs || []),
      ...Object.keys(state.mysteryGlyphKinds || {})
    ]);
    state.infiniteGlyphs = (state.infiniteGlyphs || []).filter(glyph => durable.has(glyph));
    return cuddleV3OriginalSyncInfiniteCards.call(this);
  };

  const cuddleV3OriginalSubmitDraft = CuddleGame.prototype.submitDraft;
  CuddleGame.prototype.submitDraft = function submitCuddleV3Draft() {
    const state = cuddleV3EnsureState(this);
    const validation = this.canSubmit();
    if (!validation.ok || Number(state.guessesUsed || 0) >= this._effectiveMaxGuesses()) {
      return cuddleV3OriginalSubmitDraft.call(this);
    }

    const word = validation.word;
    const feedback = evaluateFeedback(state.secret, word);
    const bossBefore = state.boss ? { ...state.boss } : null;
    const roundBefore = Number(state.round || 1);
    const historyLengthBefore = (state.history || []).length;
    const oldScore = Number(state.score || 0);
    const oldRoundScore = Number(state.roundScore || 0);
    const oldUnknown = (state.unknownGlyphs || []).slice();
    const oldInfinite = (state.infiniteGlyphs || []).slice();
    const oldKinds = { ...(state.mysteryGlyphKinds || {}) };
    const newMysteries = cuddleV3MysteriesForGuess(this, word, feedback);

    if (Object.keys(newMysteries).length) {
      state.mysteryGlyphKinds = { ...oldKinds, ...newMysteries };
      state.unknownGlyphs = Object.keys(state.mysteryGlyphKinds).sort();
      state.knownAbsent = (state.knownAbsent || []).filter(letter => !state.unknownGlyphs.includes(letter));
      // Do not sync yet: the draft still points at the finite card IDs. The
      // original submit discards those IDs and then promotes these glyphs.
      state.infiniteGlyphs = unique([...state.infiniteGlyphs, ...state.unknownGlyphs]).sort();
    }

    let questExtra = 0;
    let solveExtra = 0;
    if (!bossBefore) {
      let questComplete = false;
      if (state.activeQuest) {
        try {
          questComplete = Boolean(this.wouldDraftCompleteQuest());
        } catch {
          questComplete = false;
        }
      }
      if (questComplete) {
        questExtra = Number(state.cuddleBonuses.questSpark || 0) * 5
          + (cuddleV3HasSynergy(this, "questBinding") ? 5 : 0);
      }
      if (word === state.secret && cuddleV3HasSynergy(this, "goldenTempo")) solveExtra = 20;
      const extra = questExtra + solveExtra;
      if (extra > 0) {
        state.score += extra;
        state.roundScore += extra;
      }
    }

    const result = cuddleV3OriginalSubmitDraft.call(this);
    if (!result?.ok) {
      state.score = oldScore;
      state.roundScore = oldRoundScore;
      state.unknownGlyphs = oldUnknown;
      state.infiniteGlyphs = oldInfinite;
      state.mysteryGlyphKinds = oldKinds;
      return result;
    }

    const entry = (this.state.history || []).length > historyLengthBefore
      ? this.state.history[this.state.history.length - 1]
      : null;
    if (entry?.word === word) {
      if (questExtra) entry.cuddleQuestBonus = questExtra;
      if (solveExtra) entry.cuddleSolveBonus = solveExtra;
    }

    const sameBossRound = Boolean(
      bossBefore
      && this.state.boss
      && this.state.boss.id === bossBefore.id
      && this.state.boss.gate === bossBefore.gate
      && Number(this.state.round || 1) === roundBefore
    );
    if (sameBossRound) {
      const nextKinds = { ...oldKinds };
      unique(word.split("").map(glyphForLetter)).forEach(glyph => {
        if (newMysteries[glyph]) nextKinds[glyph] = newMysteries[glyph];
        else delete nextKinds[glyph];
      });
      // Delayed Feedback may just have released the previous row; letters
      // that no longer sit on any withheld tile lose their question mark.
      const stillMasked = new Set();
      (this.state.history || []).forEach(item => {
        const shown = item?.shownFeedback || [];
        String(item?.word || "").split("").forEach((letter, index) => {
          if (shown[index] === "unknown") stillMasked.add(glyphForLetter(letter));
        });
      });
      Object.keys(nextKinds).forEach(glyph => {
        if (nextKinds[glyph] === "unknown" && !stillMasked.has(glyph)) delete nextKinds[glyph];
      });
      this.state.mysteryGlyphKinds = nextKinds;
      this.state.unknownGlyphs = Object.keys(nextKinds).sort();
      this.state.knownAbsent = (this.state.knownAbsent || [])
        .filter(letter => !this.state.unknownGlyphs.includes(letter));
      this.state.infiniteGlyphs = unique([
        ...(this.state.infiniteGlyphs || []),
        ...this.state.unknownGlyphs
      ]).sort();
      this._syncInfiniteCards();
      // A mystery card may have been finite when drafted, then promoted to
      // reusable for the boss guess. If that mystery resolves now, syncing can
      // remove the promoted copy; refill the ordinary hand immediately.
      this.drawToHandLimit();
    }

    cuddleV3ExpandQuestChoices(this);
    const scriptBonus = questExtra + solveExtra;
    if (scriptBonus > 0) {
      this.state.lastMessage = `${this.state.lastMessage || ""} Reward-book bonus: +${scriptBonus} points.`.trim();
      result.cuddleBonus = scriptBonus;
      result.totalScoreDelta = Number(result.scoreDelta || 0) + scriptBonus;
    }
    this.save();
    return result;
  };

  const cuddleV3OriginalRefreshQuestRewards = CuddleGame.prototype.refreshQuestRewards;
  CuddleGame.prototype.refreshQuestRewards = function refreshCuddleV3QuestRewards() {
    const result = cuddleV3OriginalRefreshQuestRewards.call(this);
    if (result?.ok) {
      cuddleV3ExpandQuestChoices(this);
      this.save();
    }
    return result;
  };

  const cuddleV3OriginalGetRulesSummary = CuddleGame.prototype.getRulesSummary;
  CuddleGame.prototype.getRulesSummary = function getCuddleV3RulesSummary() {
    const summary = cuddleV3OriginalGetRulesSummary.call(this);
    const state = cuddleV3EnsureState(this);
    summary.questPoints += Number(state?.cuddleBonuses?.questSpark || 0) * 5
      + (cuddleV3HasSynergy(this, "questBinding") ? 5 : 0);
    return summary;
  };

  const cuddleV3OriginalUpgradeSummary = CuddleGame.prototype.getUpgradeSummary;
  CuddleGame.prototype.getUpgradeSummary = function getCuddleV3UpgradeSummary() {
    const state = cuddleV3EnsureState(this);
    const lines = cuddleV3OriginalUpgradeSummary.call(this);
    CUDDLE_V3_CUSTOM_REWARDS.forEach(definition => {
      const count = Number(state.cuddleBonuses[definition.id] || 0);
      if (count) lines.push(`${definition.icon} ${definition.title} ×${count}`);
    });
    state.rewardSynergies.forEach(id => {
      const synergy = cuddleV3SynergyDefinition(id);
      if (synergy) lines.push(`${synergy.icon} Combo: ${synergy.title}`);
    });
    return unique(lines);
  };

  const cuddleV3OriginalCurrentModifications = CuddleGame.prototype.getCurrentModifications;
  CuddleGame.prototype.getCurrentModifications = function getCuddleV3CurrentModifications() {
    const state = cuddleV3EnsureState(this);
    const lines = cuddleV3OriginalCurrentModifications.call(this);
    CUDDLE_V3_CUSTOM_REWARDS.forEach(definition => {
      const count = Number(state.cuddleBonuses[definition.id] || 0);
      if (count) lines.push(`${definition.icon} ${definition.title} ×${count}`);
    });
    state.rewardSynergies.forEach(id => {
      const synergy = cuddleV3SynergyDefinition(id);
      if (synergy) lines.push(`${synergy.icon} ${synergy.title} combination active`);
    });
    return unique(lines);
  };

  CuddleGame.prototype.getMysteryKind = function getCuddleV3MysteryKind(glyph) {
    const state = cuddleV3EnsureState(this);
    return state?.mysteryGlyphKinds?.[glyphForLetter(glyph)] || null;
  };
  CuddleGame.prototype.dismissBossRewardNotice = function dismissCuddleV3BossRewardNotice() {
    const state = cuddleV3EnsureState(this);
    if (!state?.bossRewardNotice) return { ok: false };
    state.bossRewardNotice = null;
    this.save();
    return { ok: true };
  };
  CuddleGame.prototype.dismissSynergyNotice = function dismissCuddleV3SynergyNotice() {
    const state = cuddleV3EnsureState(this);
    if (!state?.synergyNotice) return { ok: false };
    state.synergyNotice = null;
    this.save();
    return { ok: true };
  };
  CuddleGame.prototype.dismissBurdenNotice = function dismissCuddleV3BurdenNotice() {
    const state = cuddleV3EnsureState(this);
    if (!state?.burdenNotice) return { ok: false };
    state.burdenNotice = null;
    this.save();
    return { ok: true };
  };
  CuddleGame.prototype.getRewardBook = function getCuddleV3RewardBook() {
    const state = cuddleV3EnsureState(this);
    const history = (state.rewardBookHistory || []).slice().reverse();
    const synergies = CUDDLE_V3_SYNERGIES.map(definition => ({
      id: definition.id,
      icon: definition.icon,
      title: definition.title,
      description: definition.description,
      unlocked: state.rewardSynergies.includes(definition.id)
    }));
    // Every collected reward fills one script; synergies add a bonus flourish.
    const progress = Math.min(16, history.length + state.rewardSynergies.length);
    return {
      progress,
      maximum: 16,
      history,
      synergies,
      customRewards: CUDDLE_V3_CUSTOM_REWARDS.map(definition => ({
        ...definition,
        count: Number(state.cuddleBonuses[definition.id] || 0)
      }))
    };
  };
  /* UMT_CUDDLE_REBALANCE_V3: ENGINE END */
  window.CuddleEngine = Object.freeze({
    CuddleGame,
    VERSION,
    STORAGE_KEY,
    THRESHOLDS,
    MAX_GUESSES,
    BASE_HAND_SIZE,
    BASE_MULLIGANS,
    BASE_MULLIGAN_SIZE,
    WHOLE_ROUND_BOSSES,
    MASK_SPAN_EFFECTS,
    VOWELS,
    ALWAYS_AVAILABLE_VOWELS,
    normalizeWords,
    evaluateFeedback,
    tokensForWord,
    glyphForLetter
  });
}());

/* UMT_CUDDLE_BALANCE_REFRESH_HARDMODE_V1: ENGINE START */
(function () {
  "use strict";

  const Engine = window.CuddleEngine;
  const CuddleGame = Engine && Engine.CuddleGame;
  if (!CuddleGame) return;

  const prototype = CuddleGame.prototype;
  const baseHandSize = Number(Engine.BASE_HAND_SIZE) || 5;
  const retiredUpgradeIds = new Set(["yellowPoints", "earlyRoundPoint", "questCadence"]);
  const customUpgradeDefinitions = Object.freeze([
    {
      id: "greyPointBoost",
      key: "greyPointBoost",
      icon: "G+",
      title: "Grey Matters",
      description: "Grey tiles are worth 1 point more. Yellow and green keep their values. This reward stacks."
    },
    {
      id: "handSizeBoost",
      key: "handSizeBoost",
      icon: "H+",
      title: "Bigger Hand",
      description: "Hold 1 more consonant. Level 2: 2 more. Level 3: 3 more."
    },
    {
      id: "mulliganValueBoost",
      key: "mulliganValueBoost",
      icon: "M+",
      title: "Mulligan Dividend",
      description: "Each unused mulligan pays 3 more points when you solve (4 instead of 1). Level 2: 6 more (7). Level 3: 9 more (10)."
    },
    {
      id: "earlySolveBoost",
      key: "earlySolveBoost",
      icon: "E+",
      title: "Early Finish",
      description: "Each spare guess pays 5 more points. Level 2: 10 more. Level 3: 20 more."
    },
    {
      id: "colourTrade",
      key: "colourTrade",
      icon: "G+",
      title: "Colour Surge",
      description: "Green tiles pay 0.5 more points. Level 2: 1 more. Level 3: 1.5 more."
    },
    {
      id: "greyscale",
      key: "greyscale",
      icon: "⬛",
      title: "Greyscale",
      description: "Grey tiles pay 1 point. Level 2: 2 points. Level 3: 3 points."
    }
  ]);
  const customUpgradeIds = new Set(customUpgradeDefinitions.map(item => item.id));
  // Greyscale is a one-time pick. (It used to also zero yellow and green,
  // and shut Colour Surge out after it; it's pure upside now.)
  // Colour Surge and Greyscale go up to three levels, an even step each.
  const COLOUR_REWARD_MAX = 3;
  function onceOnlyTaken(state, id) {
    return (id === "greyscale" || id === "colourTrade")
      && finiteNumber(state?.balanceRewardCounts?.[id]) >= COLOUR_REWARD_MAX;
  }
  const goldenTempoDefinition = Object.freeze({
    id: "goldenTempo",
    icon: "⚡",
    title: "Golden Tempo",
    description: "Colour Surge or Richer Colours + Early Finish: every solved stage gives +20 points."
  });

  function finiteNumber(value, fallback = 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function choiceIdentity(choice) {
    return String(choice?.key || choice?.id || "");
  }

  function uniqueLines(lines) {
    return [...new Set((Array.isArray(lines) ? lines : []).filter(Boolean).map(String))];
  }

  function ensureBalanceState(game) {
    if (!game || !game.state) return null;
    const state = game.state;
    state.upgrades = state.upgrades || {};
    const upgrades = state.upgrades;
    upgrades.greyPoints = finiteNumber(upgrades.greyPoints);
    upgrades.handSizeBonus = Math.max(0, finiteNumber(upgrades.handSizeBonus));
    upgrades.mulliganPointBonus = finiteNumber(upgrades.mulliganPointBonus);
    upgrades.earlyRoundPoint = finiteNumber(upgrades.earlyRoundPoint);
    upgrades.yellowPoints = finiteNumber(upgrades.yellowPoints);
    upgrades.yellowOnlyPoints = finiteNumber(upgrades.yellowOnlyPoints);
    upgrades.greenOnlyPoints = finiteNumber(upgrades.greenOnlyPoints);
    const hadZeroColours = finiteNumber(upgrades.zeroColourPoints) > 0;

    state.upgradeRefreshesUsed = Math.max(
      0,
      Math.floor(finiteNumber(state.upgradeRefreshesUsed))
    );

    const savedCounts = state.balanceRewardCounts
      && typeof state.balanceRewardCounts === "object"
      && !Array.isArray(state.balanceRewardCounts)
      ? state.balanceRewardCounts
      : {};
    state.balanceRewardCounts = {};
    customUpgradeDefinitions.forEach(definition => {
      state.balanceRewardCounts[definition.id] = Math.max(
        0,
        Math.floor(finiteNumber(savedCounts[definition.id]))
      );
    });
    // A run saved while Greyscale still zeroed the colours: give yellow and
    // green back, along with any Colour Surge bonus Greyscale wiped.
    if (hadZeroColours) {
      upgrades.yellowPoints = Math.max(upgrades.yellowPoints, state.balanceRewardCounts.colourTrade * 3);
    }
    upgrades.zeroColourPoints = 0;

    state.rewardBookHistory = (Array.isArray(state.rewardBookHistory)
      ? state.rewardBookHistory
      : [])
      .filter(item => item && typeof item === "object")
      .slice(-40);
    state.rewardSynergies = [...new Set(
      (Array.isArray(state.rewardSynergies) ? state.rewardSynergies : [])
        .filter(id => typeof id === "string" && id)
    )];
    return state;
  }

  function signed(value) {
    const number = finiteNumber(value);
    return number > 0 ? `+${number}` : String(number);
  }

  function recordCustomReward(game, choice) {
    const state = ensureBalanceState(game);
    if (!state || !choice) return;
    state.rewardBookHistory.push({
      id: choice.id || "reward",
      icon: choice.icon || "✨",
      title: choice.title || "Reward",
      description: choice.description || "",
      kind: "round",
      round: Number(state.round || 1)
    });
    state.rewardBookHistory = state.rewardBookHistory.slice(-200);
  }

  // Golden Tempo was retired with the other pairs (cuddle-schools.js).
  function unlockGoldenTempoIfReady(_game) {
    return [];
  }

  const originalHydrateState = prototype._hydrateState;
  prototype._hydrateState = function hydrateBalanceState() {
    if (typeof originalHydrateState === "function") originalHydrateState.call(this);
    const state = ensureBalanceState(this);
    if (!state || state.status !== "upgrade" || !Array.isArray(state.upgradeChoices)) return;
    const invalidSavedChoice = state.upgradeChoices.some(choice => (
      retiredUpgradeIds.has(choice?.id)
      || onceOnlyTaken(state, choice?.id)
    ));
    if (invalidSavedChoice) state.upgradeChoices = this._generateUpgradeChoices();
  };

  const originalGetHandLimit = prototype.getHandLimit;
  prototype.getHandLimit = function getUpgradedHandLimit() {
    ensureBalanceState(this);
    const base = typeof originalGetHandLimit === "function"
      ? finiteNumber(originalGetHandLimit.call(this), baseHandSize)
      : baseHandSize;
    return Math.max(1, base + finiteNumber(this.state.upgrades.handSizeBonus));
  };

  const originalRulesSummary = prototype.getRulesSummary;
  prototype.getRulesSummary = function getBalancedRulesSummary() {
    const state = ensureBalanceState(this);
    const rules = typeof originalRulesSummary === "function"
      ? (originalRulesSummary.call(this) || {})
      : {};
    const upgrades = state?.upgrades || {};
    const coloursDisabled = upgrades.zeroColourPoints > 0;
    return {
      ...rules,
      handSize: this.getHandLimit(),
      greyPoints: finiteNumber(upgrades.greyPoints),
      yellowPoints: coloursDisabled
        ? 0
        : finiteNumber(rules.yellowPoints, 1 + finiteNumber(upgrades.yellowPoints) + finiteNumber(upgrades.yellowOnlyPoints)),
      greenPoints: coloursDisabled
        ? 0
        : finiteNumber(rules.greenPoints, 2 + finiteNumber(upgrades.yellowPoints) + finiteNumber(upgrades.greenOnlyPoints)),
      earlyPoint: finiteNumber(rules.earlyPoint, 5 + finiteNumber(upgrades.earlyRoundPoint)),
      // (The base's own UNUSED_MULLIGAN_POINTS, 1, out of this block's reach.)
      mulliganPoints: finiteNumber(rules.mulliganPoints, 1)
        + finiteNumber(upgrades.mulliganPointBonus)
    };
  };

  const originalUpgradeCatalog = prototype._upgradeCatalog;
  prototype._upgradeCatalog = function getBalancedUpgradeCatalog() {
    const state = ensureBalanceState(this);
    const originalChoices = typeof originalUpgradeCatalog === "function"
      ? originalUpgradeCatalog.call(this)
      : [];
    const choices = (Array.isArray(originalChoices) ? originalChoices : []).filter(choice => (
      !retiredUpgradeIds.has(choice?.id) && !customUpgradeIds.has(choice?.id)
    ));
    const additions = customUpgradeDefinitions.filter(definition => (
      !onceOnlyTaken(state, definition.id)
    ));
    return [...choices, ...additions].map(choice => ({
      ...choice,
      key: choice.key || choice.id
    }));
  };

  const originalChooseUpgrade = prototype.chooseUpgrade;
  prototype.chooseUpgrade = function chooseBalancedUpgrade(choiceKey) {
    if (this.state?.status !== "upgrade") {
      return typeof originalChooseUpgrade === "function"
        ? originalChooseUpgrade.call(this, choiceKey)
        : { ok: false, error: "No reward choice is open." };
    }
    const state = ensureBalanceState(this);
    const choice = Array.isArray(state.upgradeChoices)
      ? state.upgradeChoices.find(item => choiceIdentity(item) === String(choiceKey))
      : null;
    if (!choice || !customUpgradeIds.has(choice.id)) {
      return typeof originalChooseUpgrade === "function"
        ? originalChooseUpgrade.call(this, choiceKey)
        : { ok: false, error: "That badge isn't available." };
    }
    if (onceOnlyTaken(state, choice.id)) {
      return { ok: false, error: `${choice.title || "That reward"} is already at its top level.` };
    }

    const upgrades = state.upgrades;
    switch (choice.id) {
      case "greyPointBoost":
        // Pure upside: grey starts paying without costing the colours
        // anything.
        upgrades.greyPoints += 1;
        break;
      case "handSizeBoost":
        upgrades.handSizeBonus += 1;
        break;
      case "colourTrade": {
        // +0.75 a green, then 1.5, then 2.25: an even step each level.
        // A row's colour points are rounded down (see submitDraft).
        upgrades.greenOnlyPoints += 0.75;
        break;
      }
      case "greyscale": {
        // Greys only: 1, 2, then 3 a grey -- the Eliminator's engine.
        upgrades.greyPoints += 1;
        break;
      }
      case "mulliganValueBoost":
        // 2, 3, then 4 more for each unused mulligan (3 a level made it
        // the strongest common badge by far).
        upgrades.mulliganPointBonus += finiteNumber(state.balanceRewardCounts[choice.id]) > 0 ? 1 : 2;
        break;
      case "earlySolveBoost":
        upgrades.earlyRoundPoint += 5;
        break;
      default:
        return { ok: false, error: "Unknown badge." };
    }

    state.balanceRewardCounts[choice.id] += 1;
    recordCustomReward(this, choice);
    const unlocked = unlockGoldenTempoIfReady(this);
    state.lastMessage = `${choice.title} acquired.${unlocked.length ? ` ${unlocked.map(item => item.title).join(" + ")} unlocked.` : ""}`;
    state.upgradeChoices = [];
    state.upgradePhase = null;
    state.upgradeMilestone = null;
    this._advanceRound();
    this.save();
    return { ok: true, synergies: unlocked.map(item => item.id) };
  };

  // A waystone (a map stop that hands out one upgrade) is a take-it-or-
  // leave-it offer: no refreshing. The flag is set when it opens and cleared
  // when the pick is made (cuddle-branch-map.js).
  prototype.isWaystoneUpgrade = function isWaystoneUpgrade() {
    const state = this.state;
    return Boolean(state && state.status === "upgrade" && state.waystoneOffer);
  };

  // Refreshing a reward screen costs $3, then $5, $7... (2 more each time,
  // reset every screen). Haggler (cuddle-rebalance-v5.js) makes it $0, $1,
  // then $3, $5, $7...; level 2: $0, $0, $1, $3...; level 3: $0, $0, then
  // $1 each.
  prototype.hagglerLevel = function hagglerLevel() {
    try {
      return Math.max(0, Number(window.CuddleRebalanceV5?.upgradeLevel?.(this, "umtHaggler")) || 0);
    } catch (_error) {
      return 0;
    }
  };

  prototype.hasHaggler = function hasHaggler() {
    return this.hagglerLevel() > 0;
  };

  prototype.getUpgradeRefreshCost = function getUpgradeRefreshCost() {
    if (this.isWaystoneUpgrade()) return null;
    const state = ensureBalanceState(this);
    const used = state ? state.upgradeRefreshesUsed : 0;
    const haggler = this.hagglerLevel();
    if (haggler >= 3) return used < 2 ? 0 : 1;
    if (haggler === 2) return used < 2 ? 0 : (used - 1) * 2 - 1;
    if (haggler === 1) return used === 0 ? 0 : used * 2 - 1;
    return 3 + used * 2;
  };

  prototype.refreshUpgradeChoices = function refreshUpgradeChoices() {
    if (this.state?.status !== "upgrade") {
      return { ok: false, error: "No between-round reward choices are open." };
    }
    if (this.isWaystoneUpgrade()) {
      return { ok: false, error: "A waystone's offer can't be refreshed." };
    }
    const state = ensureBalanceState(this);
    const cost = this.getUpgradeRefreshCost();
    // Paid in Money (the spendable currency), not Points -- Points are the
    // run's score and what boss gates are measured against, so charging
    // them here made a reroll cost progress rather than resources.
    const wallet = finiteNumber(state.cuddleMoney);
    if (cost > 0 && cost > wallet) {
      return { ok: false, error: `You need $${cost} to refresh these choices.` };
    }

    const currentChoices = (Array.isArray(state.upgradeChoices) ? state.upgradeChoices : [])
      .filter(Boolean);
    const choiceCount = Math.max(1, currentChoices.length || 3);
    const currentKey = currentChoices.map(choiceIdentity).sort().join("|");
    // A refresh should show new cards: keep the draw that repeats the
    // fewest of the cards already on screen, stopping at the first with
    // none. (Only a draw identical to the current one used to be
    // rejected, so a card could survive refresh after refresh.)
    const shownKeys = new Set(currentChoices.map(choiceIdentity));
    let nextChoices = [];
    let fewestRepeats = Infinity;
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const generated = this._generateUpgradeChoices();
      const drawn = (Array.isArray(generated) ? generated : []).filter(Boolean);
      if (!drawn.length) continue;
      const drawnKey = drawn.map(choiceIdentity).sort().join("|");
      if (drawnKey === currentKey) continue;
      const repeats = drawn.filter(choice => shownKeys.has(choiceIdentity(choice))).length;
      if (repeats < fewestRepeats) {
        nextChoices = drawn;
        fewestRepeats = repeats;
      }
      if (repeats === 0) break;
    }

    let nextKey = nextChoices.map(choiceIdentity).sort().join("|");
    if (!nextChoices.length || nextKey === currentKey) {
      const currentKeys = new Set(currentChoices.map(choiceIdentity));
      const catalogResult = this._upgradeCatalog();
      const catalog = (Array.isArray(catalogResult) ? catalogResult : [])
        .filter(Boolean)
        .map(choice => ({ ...choice, key: choice.key || choice.id }));
      nextChoices = [
        ...catalog.filter(choice => !currentKeys.has(choiceIdentity(choice))),
        ...catalog.filter(choice => currentKeys.has(choiceIdentity(choice)))
      ].slice(0, choiceCount);
      nextKey = nextChoices.map(choiceIdentity).sort().join("|");
    }
    if (!nextChoices.length || nextKey === currentKey) {
      return { ok: false, error: "There are no different reward choices available right now." };
    }

    if (cost > 0) state.cuddleMoney = wallet - cost;
    state.upgradeRefreshesUsed += 1;
    state.upgradeChoices = nextChoices;
    state.lastMessage = cost === 0
      ? "Reward choices refreshed for free."
      : `Reward choices refreshed for $${cost}.`;
    this.save();
    return { ok: true, cost, message: state.lastMessage };
  };

  const originalAdvanceRound = prototype._advanceRound;
  prototype._advanceRound = function advanceAfterBalancedUpgrade() {
    if (this.state) this.state.upgradeRefreshesUsed = 0;
    return typeof originalAdvanceRound === "function"
      ? originalAdvanceRound.call(this)
      : undefined;
  };

  const originalUpgradeSummary = prototype.getUpgradeSummary;
  prototype.getUpgradeSummary = function getBalancedUpgradeSummary() {
    const state = ensureBalanceState(this);
    const rules = this.getRulesSummary();
    const removed = state.removedLetters && state.removedLetters.length
      ? state.removedLetters.join(", ")
      : "None";
    const previous = typeof originalUpgradeSummary === "function"
      ? originalUpgradeSummary.call(this)
      : [];
    const replacedPrefixes = [
      "Counted hand size:",
      "Tile values:",
      "Mulligans:",
      "Yellow value:",
      "Early value:",
      "Early solve:",
      "Quest value:",
      "Quest cadence:",
      "Quest refreshes:",
      "Quest reward refreshes:",
      "Removed letters:"
    ];
    const preserved = (Array.isArray(previous) ? previous : []).filter(line => (
      !replacedPrefixes.some(prefix => String(line).startsWith(prefix))
    ));
    const customLines = customUpgradeDefinitions
      .filter(definition => state.balanceRewardCounts[definition.id] > 0)
      .map(definition => (
        `${definition.icon} ${definition.title} ×${state.balanceRewardCounts[definition.id]}`
      ));
    return uniqueLines([
      `Counted hand size: ${rules.handSize}`,
      `Tile values: grey ${signed(rules.greyPoints)}, yellow ${signed(rules.yellowPoints)}, green ${signed(rules.greenPoints)}`,
      `Mulligans: ${rules.mulligans} × up to ${rules.mulliganSize}; ${signed(rules.mulliganPoints)} per unused mulligan`,
      `Early solve: ${signed(rules.earlyPoint)} per unused guess`,
      `Quest value: ${signed(rules.questPoints)}`,
      `Quests on guesses: ${(rules.questGuesses || [2, 5]).join(", ")}`,
      `Quest reward refreshes: ${rules.questRefreshes}`,
      `Removed letters: ${removed}`,
      ...preserved,
      ...customLines
    ]);
  };

  const originalCurrentModifications = prototype.getCurrentModifications;
  prototype.getCurrentModifications = function getBalancedCurrentModifications() {
    const state = ensureBalanceState(this);
    const upgrades = state.upgrades;
    let modifications = typeof originalCurrentModifications === "function"
      ? originalCurrentModifications.call(this)
      : [];
    modifications = (Array.isArray(modifications) ? modifications : [])
      .filter(line => !String(line).startsWith("No run upgrades yet"));

    if (upgrades.handSizeBonus) {
      modifications.push(`Counted hand size is ${this.getHandLimit()}`);
    }
    if (upgrades.greyPoints) {
      modifications.push(`Grey tiles score ${signed(upgrades.greyPoints)} each`);
    }
    if (upgrades.mulliganPointBonus) {
      modifications.push(`Unused mulligans are worth +${upgrades.mulliganPointBonus} extra each`);
    }
    customUpgradeDefinitions.forEach(definition => {
      const count = state.balanceRewardCounts[definition.id];
      if (count) modifications.push(`${definition.icon} ${definition.title} ×${count}`);
    });

    const unique = uniqueLines(modifications);
    return unique.length
      ? unique
      : ["No run upgrades yet; base Cuddle rules are active."];
  };

  const originalRewardBook = prototype.getRewardBook;
  prototype.getRewardBook = function getBalancedRewardBook() {
    const state = ensureBalanceState(this);
    const book = typeof originalRewardBook === "function"
      ? (originalRewardBook.call(this) || {})
      : {};
    const existingCustom = Array.isArray(book.customRewards) ? book.customRewards : [];
    const existingIds = new Set(existingCustom.map(item => item?.id).filter(Boolean));
    const customRewards = [
      ...existingCustom,
      ...customUpgradeDefinitions
        .filter(definition => !existingIds.has(definition.id))
        .map(definition => ({
          ...definition,
          count: state.balanceRewardCounts[definition.id]
        }))
    ];
    let synergies = (Array.isArray(book.synergies) ? book.synergies : []).map(item => (
      item?.id === goldenTempoDefinition.id
        ? { ...item, ...goldenTempoDefinition, unlocked: state.rewardSynergies.includes(item.id) }
        : item
    ));
    if (!synergies.some(item => item?.id === goldenTempoDefinition.id)) {
      synergies.push({
        ...goldenTempoDefinition,
        unlocked: state.rewardSynergies.includes(goldenTempoDefinition.id)
      });
    }
    const history = Array.isArray(book.history)
      ? book.history
      : state.rewardBookHistory.slice().reverse();
    const maximum = Math.max(1, finiteNumber(book.maximum, 16));
    const progress = Number.isFinite(Number(book.progress))
      ? Number(book.progress)
      : Math.min(maximum, history.length + state.rewardSynergies.length);
    return {
      ...book,
      progress,
      maximum,
      history,
      synergies,
      customRewards
    };
  };
}());
/* UMT_CUDDLE_BALANCE_REFRESH_HARDMODE_V1: ENGINE END */

/* UMT_CUDDLE_REWARD_ECHO_V1: ENGINE START */
// Adds one special round-reward card, "Reward Echo": picking it arms a flag
// instead of doing anything itself, and the very next round-reward pick
// (from whichever layer actually handles it) gets replayed once more on
// top of its own single application. Appended last, after every other
// engine layer, so this sees and can consume every possible pick -- an
// earlier position would miss picks the balance-refresh layer's own new
// cards (Grey Matters, Bigger Hand, ...) handle entirely by themselves
// without ever calling back into an "original" chooseUpgrade.
(function () {
  "use strict";

  const Engine = window.CuddleEngine;
  const CuddleGame = Engine && Engine.CuddleGame;
  if (!CuddleGame) return;

  const REWARD_ECHO_DEFINITION = Object.freeze({
    id: "rewardEcho",
    key: "rewardEcho",
    icon: "🔁",
    title: "Reward Echo",
    description: "The next badge you pick on a reward screen comes at its top level."
  });

  // Fields safe to diff-and-replay: pure accumulators everywhere they're
  // touched. Deliberately excludes yellowPoints/greyPoints/zeroColourPoints
  // -- Colour Surge and Greyscale can SET those (e.g. yellowPoints to 0)
  // rather than increment them, and replaying a "set to 0" delta as if it
  // were a repeatable +N would drive the real value negative instead of
  // just leaving it at 0.
  const UNSAFE_UPGRADE_KEYS = new Set(["yellowPoints", "greyPoints", "zeroColourPoints"]);

  const originalUpgradeCatalog = CuddleGame.prototype._upgradeCatalog;
  CuddleGame.prototype._upgradeCatalog = function getUpgradeCatalogWithEcho() {
    const state = this.state;
    const base = typeof originalUpgradeCatalog === "function"
      ? originalUpgradeCatalog.call(this)
      : [];
    // Never offer a second Echo while one is already armed -- picking it
    // again would just silently overwrite the first without ever doing
    // anything extra, which reads as a wasted pick.
    if (state?.pendingRewardEcho) return base;
    return [...base, { ...REWARD_ECHO_DEFINITION }];
  };

  const originalChooseUpgrade = CuddleGame.prototype.chooseUpgrade;
  CuddleGame.prototype.chooseUpgrade = function chooseUpgradeWithEcho(choiceKey) {
    const state = this.state;
    const callOriginal = () => (
      typeof originalChooseUpgrade === "function"
        ? originalChooseUpgrade.call(this, choiceKey)
        : { ok: false, error: "No reward choice is open." }
    );

    if (state?.status !== "upgrade") return callOriginal();

    const choice = Array.isArray(state.upgradeChoices)
      ? state.upgradeChoices.find(item => String(item?.key || item?.id) === String(choiceKey))
      : null;

    if (choice?.id === "rewardEcho") {
      state.pendingRewardEcho = true;
      state.upgradeChoices = [];
      state.upgradePhase = null;
      state.upgradeMilestone = null;
      state.lastMessage = "Reward Echo armed: the next badge you pick comes at its top level.";
      this._advanceRound();
      this.save();
      return { ok: true };
    }

    if (!state?.pendingRewardEcho) return callOriginal();

    state.pendingRewardEcho = false;
    const beforeBonuses = { ...(state.cuddleBonuses || {}) };
    const beforeUpgrades = { ...(state.upgrades || {}) };

    const result = callOriginal();
    if (!result?.ok) {
      // Nothing was actually consumed by this failed pick -- leave Echo
      // armed for a real attempt instead of burning it on a rejection.
      state.pendingRewardEcho = true;
      return result;
    }

    let echoed = false;
    if (state.cuddleBonuses) {
      for (const key of Object.keys(state.cuddleBonuses)) {
        const delta = Number(state.cuddleBonuses[key] || 0) - Number(beforeBonuses[key] || 0);
        if (!delta) continue;
        const cap = this._cuddleV3RewardDefinition?.(key)?.max ?? Infinity;
        const replayed = Number(state.cuddleBonuses[key] || 0) + delta;
        state.cuddleBonuses[key] = Math.min(cap, replayed);
        echoed = true;
      }
    }
    if (state.upgrades) {
      for (const key of Object.keys(state.upgrades)) {
        if (UNSAFE_UPGRADE_KEYS.has(key)) continue;
        const before = Number(beforeUpgrades[key] || 0);
        const after = Number(state.upgrades[key] || 0);
        const delta = after - before;
        if (!delta) continue;
        state.upgrades[key] = after + delta;
        echoed = true;
      }
    }

    if (echoed) {
      state.lastMessage = `${state.lastMessage || ""} Reward Echo: ${choice?.title || "that reward"} applied twice.`.trim();
      this.save();
    }

    return result;
  };
}());
/* UMT_CUDDLE_REWARD_ECHO_V1: ENGINE END */

/* UMT_CUDDLE_EXPANSION_V1: ENGINE START
 * Difficulty tiers, a permanent post-boss "ratchet" (the boss you declined
 * keeps costing you, forever, one guess deeper each time), score
 * milestones, concurrent quests, a joker wildcard letter, three new
 * bosses, and a handful of smaller reward tweaks. Appended last so it sees
 * (and can layer on top of) every earlier engine pass -- same composition
 * pattern as V2/V3/hardmode-refresh/reward-echo above: capture whatever is
 * currently on the prototype, wrap it, delegate for anything this layer
 * doesn't care about.
 *
 * All new persistent state lives under state.megaState rather than inside
 * state.upgrades -- Reward Echo (just above) replays a chooseUpgrade pick
 * by diffing every key of state.upgrades and re-applying the delta, and a
 * new counter dropped into that object would get silently tripled by a
 * mechanic that was never designed for it. Keeping this layer's state in
 * its own namespace sidesteps that entirely.
 */
(function () {
  "use strict";

  // Fast Lane: see freeOpeners at the top of the file (a separate scope).
  function freeOpeners(game) {
    try {
      return Math.max(0, Math.floor(Number(window.CuddleNewBadges?.freeOpeners?.(game)) || 0));
    } catch (_error) {
      return 0;
    }
  }

  const Engine = window.CuddleEngine;
  const CuddleGame = Engine && Engine.CuddleGame;
  if (!CuddleGame) return;

  const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
  const MAX_GUESSES = Number(Engine.MAX_GUESSES) || 6;
  const WHOLE_ROUND_BOSSES = Engine.WHOLE_ROUND_BOSSES || new Set();
  const RATCHET_QUEST_PENALTY = 5;

  function shuffle(items, random = Math.random) {
    const copy = items.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }
  function unique(items) {
    return [...new Set(items)];
  }

  function megaDefaults() {
    return {
      difficulty: "hard",
      startPicksRemaining: 0,
      suppressAdvance: false,
      extraGuesses: 0,
      ratchetDebuffs: [],
      milestonesClaimed100: 0,
      jokerCharges: 0,
      hasJokerUnlocked: false,
      jokerPerRoundBonus: 0,
      questRerollCharges: 0,
      activeQuests: [],
      pendingExtraQuestRewards: [],
      questPersistsForRound: false,
      handSizePenaltyThisRound: 0,
      greenCountUnlocked: false,
      ratchetOrdinalsApplied: [],
      ratchetForcedQuestGuessIndex: null,
      presetWords: null,
      unlockedSynergies: []
    };
  }

  function ensureMega(game) {
    const state = game && game.state;
    if (!state) return null;
    if (!state.megaState || typeof state.megaState !== "object") {
      state.megaState = megaDefaults();
    } else {
      const defaults = megaDefaults();
      Object.keys(defaults).forEach(key => {
        if (!(key in state.megaState)) state.megaState[key] = defaults[key];
      });
      if (!Array.isArray(state.megaState.ratchetDebuffs)) state.megaState.ratchetDebuffs = [];
      if (!Array.isArray(state.megaState.ratchetOrdinalsApplied)) state.megaState.ratchetOrdinalsApplied = [];
      if (!Array.isArray(state.megaState.activeQuests)) state.megaState.activeQuests = [];
      if (!Array.isArray(state.megaState.pendingExtraQuestRewards)) state.megaState.pendingExtraQuestRewards = [];
      if (!Array.isArray(state.megaState.unlockedSynergies)) state.megaState.unlockedSynergies = [];
    }
    return state.megaState;
  }

  const originalHydrateState = CuddleGame.prototype._hydrateState;
  CuddleGame.prototype._hydrateState = function hydrateMegaState() {
    // The base _hydrateState's normalizeCards keeps only single-A-Z-letter
    // glyphs, so an unresolved joker card (glyph "*", replaced below with
    // the real JOKER_GLYPH constant) gets silently dropped from state.hand
    // by that filter on every reload -- reproducing the "joker vanishes if
    // you leave and come back" bug. Save it aside and put it back.
    const preservedJokers = this.state && Array.isArray(this.state.hand)
      ? this.state.hand.filter(card => card && card.source === "joker" && card.glyph === JOKER_GLYPH)
      : [];
    if (typeof originalHydrateState === "function") originalHydrateState.call(this);
    if (preservedJokers.length && this.state && Array.isArray(this.state.hand)) {
      const stillPresent = this.state.hand.some(card => card.source === "joker" && card.glyph === JOKER_GLYPH);
      if (!stillPresent) this.state.hand.push(...preservedJokers);
    }
    ensureMega(this);
    ensureJokerInHand(this);
  };

  // ------------------------------------------------------------------
  // Difficulty tiers
  // ------------------------------------------------------------------
  const DIFFICULTIES = new Set(["easy", "medium", "hard"]);
  const STARTING_MONEY = Object.freeze({ easy: 50, medium: 30, hard: 20 });

  const originalStartNew = CuddleGame.prototype.startNew;
  CuddleGame.prototype.startNew = function startNewMega(difficulty) {
    const result = originalStartNew.call(this);
    const mega = ensureMega(this);
    const chosen = DIFFICULTIES.has(difficulty) ? difficulty : "hard";
    mega.difficulty = chosen;
    this.state.cuddleMoney = STARTING_MONEY[chosen];

    if (chosen !== "hard") {
      mega.startMulligans = chosen === "medium" ? 2 : 3;
      if (chosen === "easy") {
        // "Make mulligan one larger" -- one extra card per mulligan use.
        this.state.upgrades.mulliganSize = Number(this.state.upgrades.mulliganSize || 0) + 1;
      }
      this.state.mulligansLeft = this.getMulliganAllowance();

      mega.startPicksRemaining = chosen === "medium" ? 1 : 2;
      this.state.status = "upgrade";
      this.state.upgradePhase = "difficultyStart";
      this.state.upgradeMilestone = null;
      // startNew() (just above) already ran round 1's _beginRound and
      // picked its secret -- same mid-round hazard removeLetter poses to
      // a milestone pick (see claimMilestoneIfDue) applies here too.
      this.state.upgradeChoices = stripUnsafeMidRoundChoices(this._generateUpgradeChoices());
    }
    this.save();
    return this.getSnapshot();
  };

  // ------------------------------------------------------------------
  // Score milestones: every new multiple of 100 total score opens one
  // extra, ordinary reward pick (the same between-round upgrade screen,
  // just triggered by score instead of a round ending). Reuses the
  // upgradeMilestone display the UI already has wired in for this.
  // ------------------------------------------------------------------
  // A milestone can fire mid-round -- including mid-BOSS-round, since a
  // boss doesn't reset state.score, only guesses don't score there -- at
  // which point the round's secret is already fixed. A normal between-
  // round reward screen never has this problem (it opens before the next
  // secret is picked), but here a removeLetter pick could strike a letter
  // already locked into the live secret and make the round unwinnable.
  // Strip it from the offer whenever a real round is already in flight.
  function stripUnsafeMidRoundChoices(choices) {
    return (choices || []).filter(choice => choice?.id !== "removeLetter");
  }

  // Disabled per request: this used to interrupt play with an extra reward
  // pick every time total score/money crossed a new multiple of 100 ("$100
  // extra reward", "$200", ...). All three call sites below only act when
  // this returns true, so returning false unconditionally is a full,
  // no-side-effect disable -- mega.milestonesClaimed100 is left in the
  // save-state shape (still normalized in ensureMega) but never advances,
  // and no code path still reads state.upgradeMilestone as a trigger.
  function claimMilestoneIfDue(game) {
    return false;
  }

  // The refresh button can otherwise re-introduce removeLetter into a
  // milestone or difficulty-start offer -- same mid-round hazard as
  // claimMilestoneIfDue above (round 1's secret is already fixed by the
  // time difficulty-start picks run, same as any later milestone).
  const composedRefreshUpgradeChoices = CuddleGame.prototype.refreshUpgradeChoices;
  CuddleGame.prototype.refreshUpgradeChoices = function refreshUpgradeChoicesMega() {
    const result = composedRefreshUpgradeChoices.call(this);
    const phase = this.state?.upgradePhase;
    if (result?.ok && (phase === "milestone" || phase === "difficultyStart")) {
      this.state.upgradeChoices = stripUnsafeMidRoundChoices(this.state.upgradeChoices);
      this.save();
    }
    return result;
  };

  // ------------------------------------------------------------------
  // chooseUpgrade: handles the difficulty-start / milestone reward loops
  // above (which must NOT advance the round), and re-expands the
  // removeLetter choice back out to its full letter count -- V3's own
  // normalization (cuddleV3NormalizeUpgradeChoice) truncates it to a
  // single letter, and the composed chooseUpgrade only ever applies
  // choice.letters[0]. Everything else delegates straight through,
  // including Reward Echo's replay.
  // ------------------------------------------------------------------
  const composedChooseUpgrade = CuddleGame.prototype.chooseUpgrade;
  CuddleGame.prototype.chooseUpgrade = function chooseUpgradeMega(choiceKey) {
    const mega = ensureMega(this);
    if (this.state?.status !== "upgrade") {
      return composedChooseUpgrade.call(this, choiceKey);
    }

    const phase = this.state.upgradePhase;
    const specialPhase = phase === "difficultyStart" || phase === "milestone";
    const choice = (this.state.upgradeChoices || []).find(item => item.key === choiceKey);

    let result;
    if (choice?.id === "removeLetter" && Array.isArray(choice.letters) && choice.letters.length > 1) {
      this.state.removedLetters = unique([...this.state.removedLetters, ...choice.letters]).sort();
      this.state.lastMessage = `${choice.title} acquired.`;
      this.state.upgradeChoices = [];
      this.state.upgradePhase = null;
      this.state.upgradeMilestone = null;
      if (!specialPhase) this._advanceRound();
      this.save();
      result = { ok: true };
    } else if (choice?.id === "greenCount") {
      // Level 2: yellow tiles show their counts too.
      mega.greenCountLevel = Math.min(2, Math.max(Number(mega.greenCountLevel) || 0, mega.greenCountUnlocked ? 1 : 0) + 1);
      mega.greenCountUnlocked = true;
      this.state.lastMessage = `${choice.title} acquired.`;
      this.state.upgradeChoices = [];
      this.state.upgradePhase = null;
      this.state.upgradeMilestone = null;
      if (!specialPhase) this._advanceRound();
      this.save();
      result = { ok: true };
    } else if (choice?.id === "jokerPerRound") {
      mega.jokerPerRoundBonus = Number(mega.jokerPerRoundBonus || 0) + 1;
      mega.hasJokerUnlocked = true;
      this.state.lastMessage = `${choice.title} acquired.`;
      this.state.upgradeChoices = [];
      this.state.upgradePhase = null;
      this.state.upgradeMilestone = null;
      if (!specialPhase) this._advanceRound();
      this.save();
      result = { ok: true };
    } else if (specialPhase) {
      mega.suppressAdvance = true;
      result = composedChooseUpgrade.call(this, choiceKey);
      if (!result?.ok) {
        mega.suppressAdvance = false;
        return result;
      }
    } else {
      result = composedChooseUpgrade.call(this, choiceKey);
    }

    if (result?.ok && specialPhase) {
      if (phase === "difficultyStart") {
        mega.startPicksRemaining = Math.max(0, Number(mega.startPicksRemaining || 0) - 1);
        if (mega.startPicksRemaining > 0) {
          this.state.status = "upgrade";
          this.state.upgradePhase = "difficultyStart";
          this.state.upgradeChoices = stripUnsafeMidRoundChoices(this._generateUpgradeChoices());
        } else {
          this.state.status = "playing";
          this.state.upgradePhase = null;
        }
      } else {
        this.state.status = "playing";
        this.state.upgradePhase = null;
        this.state.upgradeMilestone = null;
      }
      // Resolving straight back to "playing" here skips dismissRoundIntro,
      // which is the only OTHER place that normally re-arms guess-one's
      // quest (forced or ordinary cadence) after _beginRound's own attempt
      // gets wiped by V2's "generate it only after the intro is dismissed"
      // reset. Without this call a milestone or difficulty-start pick that
      // resolves mid-round-one leaves that guess with no quest at all --
      // _ensureQuestForNextGuess re-checks claimMilestoneIfDue itself, so
      // it's also the right thing to call if picking THIS reward pushed
      // score across yet another 100.
      if (this.state.status === "playing") this._ensureQuestForNextGuess();
    }
    if (result?.ok) {
      refreshMegaSynergies(this, true);
      claimMilestoneIfDue(this);
      this.save();
    }
    return result;
  };

  // A suppressed _advanceRound() is how chooseUpgrade above applies a pick
  // via the FULL composed chain (hardmode customs, synergies, Reward Echo)
  // without letting it also advance past round 1 while more start-of-run
  // picks are still owed.
  const composedAdvanceRound = CuddleGame.prototype._advanceRound;
  CuddleGame.prototype._advanceRound = function advanceRoundMega() {
    const mega = ensureMega(this);
    if (mega.suppressAdvance) {
      mega.suppressAdvance = false;
      return undefined;
    }
    return composedAdvanceRound.call(this);
  };

  // removeLetter's catalog entry: re-request the full letter count (V3's
  // own catalog truncates it to one via cuddleV3NormalizeUpgradeChoice).
  const composedUpgradeCatalog = CuddleGame.prototype._upgradeCatalog;
  CuddleGame.prototype._upgradeCatalog = function upgradeCatalogMega() {
    const mega = ensureMega(this);
    const base = (composedUpgradeCatalog.call(this) || []).filter(item => item?.id !== "removeLetter");
    const letters = this._removalCandidates(2);
    if (letters.length) {
      const list = letters.join(" & ");
      const verb = letters.length > 1 ? "They were" : "It was";
      base.push({
        id: "removeLetter",
        key: `removeLetter:${letters.join("")}`,
        letters,
        icon: "✂️",
        title: `Cull ${list}`,
        description: `Remove ${list} from the deck and from every future answer. ${verb} drawn from the ten least-common eligible consonants.`
      });
    }
    if ((Number(mega.greenCountLevel) || (mega.greenCountUnlocked ? 1 : 0)) < 2) {
      base.push({
        id: "greenCount",
        key: "greenCount",
        icon: "🔢",
        title: "Precise Green",
        description: "From now on, a green tile also shows how many times that letter appears in the answer."
      });
    }
    base.push({
      id: "jokerPerRound",
      key: "jokerPerRound",
      icon: "🃏",
      title: "Wild Card",
      description: "Gain one joker charge at the start of every round. Stacks."
    });
    return base;
  };

  // ------------------------------------------------------------------
  // Boss reward tweaks + the three new boss rewards. Runs before the
  // composed chain so it can fully own cullRare's letter count (3, not
  // the composed chain's 2) without a second removal happening on top.
  // ------------------------------------------------------------------
  const composedApplyBossReward = CuddleGame.prototype._applyBossReward;
  CuddleGame.prototype._applyBossReward = function applyBossRewardMega(rewardId) {
    const mega = ensureMega(this);
    let message;
    if (rewardId === "cullRare") {
      // Level 2: two more.
      mega.deepCulls = Number(mega.deepCulls || 0) + 1;
      const letters = this._removalCandidates(mega.deepCulls >= 2 ? 2 : 3);
      message = letters.length
        ? (() => {
          this.state.removedLetters = unique([...this.state.removedLetters, ...letters]).sort();
          return `Deep Cull removed ${letters.join(", ")}.`;
        })()
        : "No letters were safe to remove.";
    } else if (rewardId === "questPersistReward") {
      mega.questPersistsForRound = true;
      message = "Quests now stay active for the rest of the round instead of expiring after one guess.";
    } else if (rewardId === "backupPlanReward") {
      this.state.upgrades.extraMulligans = Number(this.state.upgrades.extraMulligans || 0) + 1;
      this.state.mulligansLeft = Number(this.state.mulligansLeft || 0) + this.mulliganGain(1);
      message = "Gained one additional mulligan every round.";
    } else {
      message = composedApplyBossReward.call(this, rewardId);
    }
    refreshMegaSynergies(this, true);
    return message;
  };

  // ------------------------------------------------------------------
  // Reward-book (chooseQuestReward) tweaks: the joker, the one-time green
  // letter count, and the quest reroll charge.
  // ------------------------------------------------------------------
  const composedApplyRewardEffect = CuddleGame.prototype._applyRewardEffect;
  CuddleGame.prototype._applyRewardEffect = function applyRewardEffectMega(rewardId) {
    const mega = ensureMega(this);
    let message;
    if (rewardId === "jokerToken") {
      mega.jokerCharges = Number(mega.jokerCharges || 0) + 1;
      mega.hasJokerUnlocked = true;
      ensureJokerInHand(this);
      message = "Gained a joker charge.";
    } else if (rewardId === "questReroll") {
      mega.questRerollCharges = Number(mega.questRerollCharges || 0) + 1;
      message = "Gained a quest reroll charge.";
    } else {
      message = composedApplyRewardEffect.call(this, rewardId);
    }
    refreshMegaSynergies(this, true);
    return message;
  };

  // Spend a reroll charge to swap the active quest for a fresh one, any
  // turn (not gated behind the round's normal cadence).
  CuddleGame.prototype.rerollActiveQuest = function rerollActiveQuest() {
    const mega = ensureMega(this);
    if (this.state?.status !== "playing") return { ok: false, error: "The round is not running." };
    if (!this.state.activeQuest) return { ok: false, error: "No quest is active to reroll." };
    if (Number(mega.questRerollCharges || 0) <= 0) return { ok: false, error: "No quest reroll charges available." };
    const feasibleWords = this.getFeasibleWords();
    const next = window.CuddleQuestBook?.createQuest({
      feasibleWords,
      secret: this.state.secret,
      history: this.state.history,
      knownAbsent: this.state.knownAbsent,
      knownPresent: this.state.knownPresent,
      revealedPositions: this.state.revealedPositions,
      rareLetters: this.getRareLetters(),
      random: this.random
    });
    if (!next) return { ok: false, error: "No alternate quest is available right now." };
    mega.questRerollCharges -= 1;
    this.state.activeQuest = next;
    mega.activeQuests[0] = next;
    this.state.activeQuests = mega.activeQuests.slice();
    this.state.lastMessage = `Quest rerolled: ${next.title}.`;
    this.save();
    return { ok: true };
  };

  // ------------------------------------------------------------------
  // Joker: a wildcard hand card. Its real letter is picked only once the
  // guess is submitted (canSubmit only checks that SOME letter would
  // work), following this priority: a letter never tried this round,
  // else a letter already confirmed present (yellow/green), else a
  // letter already confirmed absent (red). Whichever tier, only a letter
  // that completes a real dictionary word is used -- if nothing in any
  // tier does, submission is blocked so the player can change the draft.
  // ------------------------------------------------------------------
  const JOKER_GLYPH = "★";

  // Every letter that turns this word into a real one, best tier first:
  // never tried this stage, then known present, then known absent.
  function jokerOptions(game, rawWord) {
    if (!rawWord.includes(JOKER_GLYPH)) return [];
    const removed = new Set(game.state.removedLetters || []);
    const tried = new Set();
    (game.state.history || []).forEach(entry => {
      String(entry.word || "").split("").forEach(letter => tried.add(letter));
    });
    const tiers = [[], [], []];
    LETTERS.forEach(letter => {
      if (removed.has(letter)) return;
      let tier = 0;
      if (tried.has(letter)) {
        const status = game.getCardKnowledgeStatus(letter);
        if (status === "yellow" || status === "green") tier = 1;
        else if (status === "red") tier = 2;
        else return;
      }
      const candidateWord = rawWord.split("").map(ch => (ch === JOKER_GLYPH ? letter : ch)).join("");
      if (!game.guessSet.has(candidateWord)) return;
      if ([...removed].some(l => candidateWord.includes(l))) return;
      tiers[tier].push({ letter, word: candidateWord, tier });
    });
    return tiers[0].concat(tiers[1], tiers[2]);
  }

  // The letter chosen for each draft word on this guess, so the same word
  // always gets the same letter: taking tiles out and back, or changing
  // the word and returning to it, doesn't reroll it. Reset each guess.
  function jokerPins(game) {
    const key = `${game.state.secret || ""}:${(game.state.history || []).length}`;
    let pins = game.state.umtJokerPins;
    if (!pins || pins.key !== key || !pins.picks) pins = game.state.umtJokerPins = { key, picks: {} };
    return pins;
  }

  function resolveJokerWord(game, rawWord) {
    const options = jokerOptions(game, rawWord);
    if (!options.length) return null;
    const pins = jokerPins(game);
    const pinned = options.find(option => option.letter === pins.picks[rawWord]);
    if (pinned) return { letter: pinned.letter, word: pinned.word };
    // A random letter from the best tier, kept from now on.
    const best = options.filter(option => option.tier === options[0].tier);
    const pick = shuffle(best, game.random)[0];
    pins.picks[rawWord] = pick.letter;
    return { letter: pick.letter, word: pick.word };
  }

  // For Joker Lens (cuddle-new-badges.js): the letter the Joker in the
  // draft would become and how many letters would work.
  CuddleGame.prototype.jokerPreview = function jokerPreview() {
    const rawWord = this.getDraftWord();
    if (rawWord.length !== 5 || !rawWord.includes(JOKER_GLYPH)) return null;
    const options = jokerOptions(this, rawWord);
    const chosen = resolveJokerWord(this, rawWord);
    return chosen ? { letter: chosen.letter, word: chosen.word, count: options.length } : null;
  };
  // Joker Lens level 2: move the draft's Joker on to the next letter that
  // works; submitting plays whichever is showing.
  CuddleGame.prototype.cycleJoker = function cycleJoker() {
    const rawWord = this.getDraftWord();
    if (rawWord.length !== 5 || !rawWord.includes(JOKER_GLYPH)) return null;
    const options = jokerOptions(this, rawWord);
    if (options.length < 2) return this.jokerPreview();
    const pins = jokerPins(this);
    const at = options.findIndex(option => option.letter === pins.picks[rawWord]);
    pins.picks[rawWord] = options[(at + 1) % options.length].letter;
    return this.jokerPreview();
  };

  // The letter a Joker in this word would become ({ letter, word } or null),
  // for screens that build words outside submitDraft (the Word Duel).
  CuddleGame.prototype.resolveJokerWord = function resolveJokerWordPublic(rawWord) {
    return resolveJokerWord(this, String(rawWord || ""));
  };

  // A joker charge used to require pressing "Use joker" to place the tile
  // in your hand before you could play it. Now any banked charge places
  // itself straight into the hand tiles automatically -- called from
  // _hydrateState (reload), _beginRound (new round), _ensureQuestForNextGuess
  // (every other status transition into "playing"), and right after a
  // charge is granted, so a charge never sits invisible waiting on a click.
  function ensureJokerInHand(game) {
    const mega = ensureMega(game);
    if (!mega || !game.state) return;
    if (game.state.status !== "playing") return;
    // Boss stages included: a per-round Joker grant (Joker Cache, Wild
    // Card) is paid into jokerCharges on every _beginRound, bosses too, and
    // skipping bosses here left those charges stranded -- the player owned
    // "two Jokers every round" and got none at the boss.
    // Quest Satchel's Joker is only for the quest's guess (it goes after),
    // so it doesn't stand in for one the player has earned.
    const hasJoker = (game.state.hand || []).some(card => card.source === "joker" && card.glyph === JOKER_GLYPH && !card.questJoker);
    if (hasJoker) return;
    if (Number(mega.jokerCharges || 0) <= 0) return;
    mega.jokerCharges -= 1;
    game.state.hand.push({ id: game._nextId("joker"), glyph: JOKER_GLYPH, source: "joker" });
  }

  const composedCardCountsTowardHandLimit = CuddleGame.prototype.cardCountsTowardHandLimit;
  // A Joker card takes up a slot in the hand like any consonant (it used
  // to sit on top of the limit). The trims above never let one go.
  // (Large Joker Cache's free starting Joker is the exception: it sits on
  // top of the hand, cuddle-burdens.js.)
  CuddleGame.prototype.cardCountsTowardHandLimit = function cardCountsTowardHandLimitMega(card) {
    if (card?.source === "joker") return !card.freeJoker;
    return composedCardCountsTowardHandLimit.call(this, card);
  };

  const composedCanSubmit = CuddleGame.prototype.canSubmit;
  CuddleGame.prototype.canSubmit = function canSubmitMega() {
    const word = this.getDraftWord();
    if (word.length === 5 && word.includes(JOKER_GLYPH)) {
      if (!resolveJokerWord(this, word)) {
        return { ok: false, error: "No letter would complete that into a real word yet." };
      }
      if ((this.state.removedLetters || []).some(letter => word.includes(letter))) {
        return { ok: false, error: "That word contains a letter removed from this run." };
      }
      return { ok: true, word };
    }
    return composedCanSubmit.call(this);
  };

  // ------------------------------------------------------------------
  // Ratchet: which boss id (if any) haunts a given guess index this
  // round, and the feedback-masking analogs it can apply. Only the six
  // bosses whose disadvantage IS a feedback transform reuse that exact
  // transform (via a temporary state.boss swap so _applyBossFeedback's
  // existing switch does the work); the rest (structural bosses, plus
  // Endurance Trial's own explicit non-pick punishment) get a themed but
  // simpler analog instead.
  //
  // A declined boss's effect is PERMANENT from here on -- every future
  // round, not just the next one -- and which guess(es) it haunts is
  // random rather than fixed: the first boss's decline claims one random
  // guess among the first three of every future round; the second
  // boss's decline claims two, among the first four, never reusing a
  // slot the first boss's decline already claimed. (No ratchet is ever
  // created for the final boss -- no round follows it.)
  // ------------------------------------------------------------------
  const MASK_KINDS = new Set(["countOnly", "delayedFeedback", "hideFeedback", "hiddenMargins", "blueMode", "fakeFeedback", "arrowMode"]);
  const RATCHET_LABEL = {
    countOnly: "Count Only",
    delayedFeedback: "Delayed Feedback",
    hideFeedback: "Hide Feedback",
    hiddenMargins: "Hidden Tiles",
    blueMode: "Blue Mode",
    arrowMode: "Arrow Signs",
    fakeFeedback: "Fake Feedback",
    quickMode: "Quick Mode (that guess scores 0)",
    noMulligans: "Steady Hand (no mulligan just before it)",
    shortHand: "Short Hand (-1 consonant, -2 on Hard)",
    questTrial: "Quest Trial (forces a quest)",
    presetWordsTrial: "Preset Trial (last guess: pick the answer from a list)",
    questEndurance: "Endurance Trial (1 card fewer for the next guess if that guess misses its quest)"
  };

  function getGuessRatchetDebuff(game, guessIndex) {
    const mega = ensureMega(game);
    return (mega.ratchetDebuffs || []).find(item => item.guessIndex === guessIndex) || null;
  }

  // How many opening rows this round's own stage already spoils: a real
  // boss's constraint window, or a mini challenge's masked guesses. Both
  // claim guess 1 upward, and the two never co-occur (challenges are not
  // offered on boss stages).
  function ownNegativeRowCount(game) {
    const state = game.state || {};
    if (game.isBossRound()) {
      const boss = state.boss || {};
      // Whole-round bosses never lift, so they claim the entire board.
      if (WHOLE_ROUND_BOSSES.has(boss.id)) {
        return Math.max(0, Number(state.maxGuesses) || MAX_GUESSES);
      }
      return Math.max(0, Number(boss.turns) || 0);
    }
    const challenge = state.cuddleRebalanceV5 && state.cuddleRebalanceV5.activeChallenge;
    return challenge && Array.isArray(challenge.masks) ? challenge.masks.length : 0;
  }

  // Which guess each ratchet debuff spoils THIS round. Every negative gets
  // a row of its own: the stage's own rows (a boss's window, or a
  // challenge's masked guesses) plus one row per ratchet, so the number of
  // spoiled guesses is the sum of the three rather than some of them
  // landing on the same guess and quietly cancelling each other out.
  //
  // A ratchet keeps the guess it was rolled for when that guess is free,
  // and slides to the next free one when it is not. A boss stage really
  // does end after its six guesses, so ratchets that find no free row
  // there are simply dropped -- and because the order is shuffled first,
  // which ones survive is random rather than always the lowest-numbered.
  // The boss's own window is never given up to make room.
  //
  // EVERY ratchet kind is placed here, not just the feedback masks. Two
  // reasons: a non-mask ratchet (Quick Mode's zeroed guess, Steady Hand's
  // blocked mulligan, Short Hand's smaller deck) spoils a row just as
  // surely and belongs in the same one-negative-per-row accounting; and
  // this is the only placement anything reads, so leaving a kind out of the
  // plan stopped it firing at all.
  //
  // The plan cache is keyed on the stage's own claimed-row count as well as
  // the round, because a challenge is attached AFTER the round begins -- a
  // plan built from the pre-challenge board would otherwise be cached and
  // reused for guesses the challenge then went on to claim.
  // Preset Trial's curse: never before guess 3, drawn from guesses 3-5.
  const PRESET_CURSE_ID = "presetWordsTrial";
  const PRESET_CURSE_FIRST = 3;
  const PRESET_CURSE_LAST = 5;

  function ratchetRowPlan(game) {
    const mega = ensureMega(game);
    const state = game.state || {};
    // submitDraft below swaps state.boss for a synthetic mask boss while a
    // ratchet's guess is scored. ownNegativeRowCount would read that stand-in
    // as the stage's own boss and rebuild the plan around a board it doesn't
    // describe, so the plan is frozen for the duration of the swap.
    if (mega.ratchetSwapInFlight && mega.ratchetRowPlan) return mega.ratchetRowPlan;
    // Fast Lane: the first guesses carry nothing, and a boss's own rows
    // start after them (a challenge's plan already starts with them).
    const delay = freeOpeners(game);
    const own = ownNegativeRowCount(game) + (game.isBossRound() ? delay : 0);
    // A Trial stop ends on a pick from its word list: no tiles on that
    // guess, so no curse lands on it or after it (one with no earlier free
    // guess skips the stage). cuddle-curses.js trialPickGuess.
    const trialPick = window.CuddlePresetTrial && typeof window.CuddlePresetTrial.trialPickGuess === "function"
      ? Number(window.CuddlePresetTrial.trialPickGuess(game)) || 0
      : 0;
    const key = [state.runId || "run", state.round || 0, state.secret || "", own, delay, trialPick].join(":");
    if (mega.ratchetRowPlanKey === key && mega.ratchetRowPlan) return mega.ratchetRowPlan;

    const debuffs = (mega.ratchetDebuffs || []).filter(Boolean);
    const claimed = new Set();
    for (let row = 1; row <= Math.max(own, delay); row += 1) claimed.add(row);

    // An ordinary stage has no guess limit (see submitDraft), so a
    // displaced ratchet always has somewhere to go.
    let lastRow = game.isBossRound()
      ? Math.max(0, Number(state.maxGuesses) || MAX_GUESSES)
      : Number.MAX_SAFE_INTEGER;
    if (trialPick > 0) lastRow = Math.min(lastRow, trialPick - 1);

    const plan = {};
    shuffle(debuffs.slice(), game.random || Math.random).forEach(debuff => {
      let row = Math.max(debuff.bossId === PRESET_CURSE_ID ? PRESET_CURSE_FIRST : 1, Number(debuff.guessIndex) || 1);
      while (row <= lastRow && claimed.has(row)) row += 1;
      if (row > lastRow) return;
      claimed.add(row);
      plan[row] = debuff.guessIndex;
    });

    mega.ratchetRowPlanKey = key;
    mega.ratchetRowPlan = plan;
    return plan;
  }

  function plannedRatchetForGuess(game, guessIndex) {
    const planned = ratchetRowPlan(game)[guessIndex];
    if (planned == null) return null;
    return getGuessRatchetDebuff(game, planned);
  }

  // Random guess slot(s) for a newly-created ratchet debuff, drawn from
  // 1..poolMax and never reusing a slot an existing debuff already claims.
  // Preset Trial's curse ends the stage on its guess, so it takes one slot
  // from guess 3 to 5 instead (see cuddle-curses.js).
  function pickRatchetGuessIndices(game, mega, count, poolMax, bossId) {
    const used = new Set((mega.ratchetDebuffs || []).map(item => Number(item?.guessIndex) || 0));
    const pool = [];
    const preset = bossId === PRESET_CURSE_ID;
    if (preset) count = 1;
    for (let index = preset ? PRESET_CURSE_FIRST : 1; index <= (preset ? PRESET_CURSE_LAST : poolMax); index += 1) {
      if (!used.has(index)) pool.push(index);
    }
    return shuffle(pool, game?.random || Math.random).slice(0, count);
  }

  const composedChooseBoss = CuddleGame.prototype.chooseBoss;
  CuddleGame.prototype.chooseBoss = function chooseBossMega(bossId) {
    const offerBefore = Array.isArray(this.state?.bossOffer) ? this.state.bossOffer.slice() : [];
    const result = composedChooseBoss.call(this, bossId);
    if (result?.ok && this.state?.boss) {
      // The boss you pick is the one whose power stays with you once it's
      // beaten (it used to be the boss you skipped, which read backwards).
      this.state.boss.ratchetSourceId = offerBefore.some(option => option.id === bossId)
        ? (this.state.boss.curseId || bossId)
        : null;
      if (this.state.boss.id === "presetWordsTrial") setupPresetWordsBoss(this);
      this.save();
    }
    return result;
  };

  const BOSSES_LEAVE_CURSES = false;
  const composedClearBoss = CuddleGame.prototype._clearBoss;
  CuddleGame.prototype._clearBoss = function clearBossMega() {
    const mega = ensureMega(this);
    const bossBefore = this.state?.boss ? { ...this.state.boss } : null;
    // Committed BEFORE the composed call, not after: clearing a non-final
    // boss cascades straight into _advanceRound()/_beginRound() for the
    // very next round inside that same call (see clearCuddleV3Boss), which
    // includes that round's own opening _ensureQuestForNextGuess() -- the
    // Quest Trial ratchet analog needs the debuff on record before that
    // happens, or the first round right after this boss never sees it.
    // A beaten boss no longer leaves a curse on later stages (the Cursed
    // Idol event and Ascension's Hexed still curse, by the player's choice).
    if (BOSSES_LEAVE_CURSES && bossBefore?.ratchetSourceId && bossBefore.gate !== "final") {
      const ordinal = Number(this.state?.bossesCleared || 0) + 1;
      if (!Array.isArray(mega.ratchetOrdinalsApplied)) mega.ratchetOrdinalsApplied = [];
      if (!mega.ratchetOrdinalsApplied.includes(ordinal)) {
        mega.ratchetOrdinalsApplied.push(ordinal);
        const bossId = bossBefore.ratchetSourceId;
        const slotCount = ordinal >= 2 ? 2 : 1;
        const poolMax = ordinal >= 2 ? 4 : 3;
        const guessIndices = pickRatchetGuessIndices(this, mega, slotCount, poolMax, bossId);
        guessIndices.forEach(guessIndex => {
          const debuff = { bossId, guessIndex };
          if (bossId === "hideFeedback") debuff.hiddenIndex = Math.floor(this.random() * 5);
          if (bossId === "hiddenMargins") debuff.hiddenIndices = shuffle([0, 1, 2, 3, 4], this.random).slice(0, 2);
          mega.ratchetDebuffs.push(debuff);
        });
        const info = window.CuddleRebalanceV5?.burdenInfo?.(bossId);
        const guesses = guessIndices.slice().sort((a, b) => a - b);
        const which = guesses.length > 1
          ? `Guesses ${guesses.slice(0, -1).join(", ")} and ${guesses[guesses.length - 1]}`
          : `Guess ${guesses[0]}`;
        this.state.burdenNotice = {
          bossId,
          title: info ? info[0] : bossId,
          description: `${which} of every stage from now on: ${info ? info[1] : "the beaten boss's power applies."}`
        };
      }
    }
    return composedClearBoss.call(this);
  };

  // Preset Trial: the answer is one of ten words shown up front, and the
  // fight allows exactly three guesses -- enough to narrow ten down with
  // good play, not enough to try them one by one.
  const PRESET_WORD_COUNT = 10;
  const PRESET_GUESSES = 3;
  function setupPresetWordsBoss(game) {
    const state = game.state;
    const mega = ensureMega(game);
    const secret = state.secret;
    const answers = typeof game.getActiveWords === "function" ? game.getActiveWords() : [];
    const pool = (answers && answers.length ? answers : game.getFeasibleWords())
      .map(word => String(word).toUpperCase())
      .filter(word => /^[A-Z]{5}$/.test(word) && word !== secret);
    const others = shuffle([...new Set(pool)], game.random).slice(0, PRESET_WORD_COUNT - 1);
    const words = shuffle([secret, ...others], game.random);
    mega.presetWords = words;
    state.maxGuesses = PRESET_GUESSES;
    state.lastMessage = `${state.lastMessage || ""} Preset Trial: the answer is one of ${words.join(", ")}.`.trim();
  }

  // A smaller hand takes effect at once: consonants beyond the new limit
  // are lost at random (vowels and the tiles in the word being built stay).
  // A missed Endurance quest: one card fewer for the next guess only. A
  // second miss in a row adds to it; once that guess is played the hand
  // draws back up as usual.
  function enduranceNextGuessPenalty(game, mega) {
    const used = Number(game.state?.guessesUsed || 0);
    const stillOn = Number(mega.handSizePenaltyNextGuess || 0) > 0 && used < Number(mega.handSizePenaltyUntilGuess || 0);
    mega.handSizePenaltyNextGuess = (stillOn ? Number(mega.handSizePenaltyNextGuess) : 0) + 1;
    mega.handSizePenaltyUntilGuess = used + 1;
  }

  function trimHandToLimit(game) {
    const state = game.state;
    if (!state || !Array.isArray(state.hand)) return "";
    const lost = [];
    while (game.getCountedHandSize() > game.getHandLimit()) {
      const candidates = state.hand.filter(card => (
        game.cardCountsTowardHandLimit(card)
        && card.source !== "joker"
        && !game.isInfiniteCard(card)
        && !(state.draft || []).includes(card.id)
      ));
      if (!candidates.length) break;
      const victim = candidates[Math.floor(game.random() * candidates.length)];
      lost.push(victim.glyph);
      game._discardCards([victim.id]);
    }
    return lost.length ? ` Lost ${lost.join(", ")}.` : "";
  }

  const composedGetHandLimit = CuddleGame.prototype.getHandLimit;
  CuddleGame.prototype.getHandLimit = function getHandLimitMega() {
    const mega = ensureMega(this);
    let limit = composedGetHandLimit.call(this);
    limit = Math.max(1, limit - Number(mega.handSizePenaltyThisRound || 0));
    // Endurance Trial: a missed quest costs one card for the next guess
    // only (until that guess is played).
    if (Number(mega.handSizePenaltyNextGuess || 0) > 0
        && Number(this.state?.guessesUsed || 0) < Number(mega.handSizePenaltyUntilGuess || 0)) {
      limit = Math.max(1, limit - Number(mega.handSizePenaltyNextGuess));
    }
    if (this.isBossRound() && this.state?.boss?.id === "shortHand") {
      limit = Math.max(1, limit - (mega.difficulty === "hard" ? 2 : 1));
    }
    if (!this.isBossRound()) {
      // Short Hand's curse: one consonant fewer on its guess, two on Hard.
      const debuff = plannedRatchetForGuess(this, Number(this.state?.guessesUsed || 0) + 1);
      if (debuff && debuff.bossId === "shortHand") {
        limit = Math.max(1, limit - (mega.difficulty === "hard" ? 2 : 1));
      }
    }
    return limit;
  };

  const composedMulligan = CuddleGame.prototype.mulligan;
  CuddleGame.prototype.mulligan = function mulliganMega(cardIds) {
    if (!this.isBossRound()) {
      const debuff = plannedRatchetForGuess(this, Number(this.state?.guessesUsed || 0) + 1);
      if (debuff && debuff.bossId === "noMulligans") {
        return { ok: false, error: "A boss curse blocks a mulligan just before this guess." };
      }
    }
    return composedMulligan.call(this, cardIds);
  };

  // ------------------------------------------------------------------
  // _beginRound: per-round mega bookkeeping, the permanent extra-guess
  // count, and resetting the concurrent-quest list
  // BEFORE the composed chain's own trailing _ensureQuestForNextGuess()
  // call runs (that call already resolves to this file's override below,
  // so the reset has to land first or it would build the new round's
  // quests on top of last round's leftovers).
  // ------------------------------------------------------------------
  const composedBeginRound = CuddleGame.prototype._beginRound;
  CuddleGame.prototype._beginRound = function beginRoundMega() {
    const mega = ensureMega(this);
    mega.activeQuests = [];
    if (this.state) this.state.activeQuests = [];
    mega.handSizePenaltyThisRound = 0;
    mega.handSizePenaltyNextGuess = 0;
    mega.handSizePenaltyUntilGuess = 0;
    mega.ratchetForcedQuestGuessIndex = null;

    composedBeginRound.call(this);

    if (this.state.boss?.id !== "presetWordsTrial") mega.presetWords = null;
    const extra = Number(mega.extraGuesses || 0);
    if (extra > 0) {
      this.state.maxGuesses = Math.max(1, (Number(this.state.maxGuesses) || MAX_GUESSES) + extra);
    }
    // Joker Cache's Jokers are deck tiles now (cuddle-burdens.js), drawn
    // like any card instead of handed out here.
    const deckJokers = typeof this._deckJokerCount === "function" ? Number(this._deckJokerCount()) || 0 : 0;
    const perRoundJokers = Math.max(0, Number(mega.jokerPerRoundBonus || 0) - deckJokers);
    if (perRoundJokers > 0) mega.jokerCharges = Number(mega.jokerCharges || 0) + perRoundJokers;
    ensureJokerInHand(this);
  };

  // ------------------------------------------------------------------
  // Concurrent quests: state.activeQuest stays the single quest every
  // earlier layer already knows how to score, message and clear. This
  // just keeps a parallel state.megaState.activeQuests array (mirrored
  // onto state.activeQuests for the UI) whose first slot is always that
  // same primary quest. (Quest Cadence used to buy extra concurrent
  // slots here; it now adds quest guesses instead, one quest at a time.)
  // ------------------------------------------------------------------
  const composedEnsureQuestForNextGuess = CuddleGame.prototype._ensureQuestForNextGuess;
  CuddleGame.prototype._ensureQuestForNextGuess = function ensureQuestForNextGuessMega() {
    const mega = ensureMega(this);
    if (claimMilestoneIfDue(this)) return;
    if (this.state.status !== "playing") return;
    ensureJokerInHand(this);

    const nextGuess = Number(this.state.guessesUsed || 0) + 1;
    const forced = plannedRatchetForGuess(this, nextGuess);
    // A quest curse's row has to carry a quest, or there is nothing to miss
    // and the row's icon promises an effect that never happens.
    const forceQuestNow = Boolean(forced && ["questTrial", "questEndurance"].includes(forced.bossId));
    // An Endurance Trial guess from the stage's own challenge or a mixed
    // boss carries a quest too, boss fight or not.
    const planForced = window.CuddleRebalanceV5?.planEffect?.(this, nextGuess - 1) === "questEndurance";

    composedEnsureQuestForNextGuess.call(this);

    if (!this.state.activeQuest && ((forceQuestNow && !this.isBossRound()) || planForced) && nextGuess <= this._effectiveMaxGuesses()) {
      const feasibleWords = this.getFeasibleWords();
      this.state.activeQuest = window.CuddleQuestBook?.createQuest({
        feasibleWords,
        secret: this.state.secret,
        history: this.state.history,
        knownAbsent: this.state.knownAbsent,
        knownPresent: this.state.knownPresent,
        revealedPositions: this.state.revealedPositions,
        rareLetters: this.getRareLetters(),
        random: this.random
      }) || { id: "validPlay", icon: "🃏", title: "Make It Count", description: "Any valid word." };
      mega.ratchetForcedQuestGuessIndex = nextGuess;
    }

    if (this.state.activeQuest) mega.activeQuests[0] = this.state.activeQuest;

    // Only ever one quest at a time (Quest Cadence adds guesses instead).
    const slots = 1;
    if (this.state.activeQuest) {
      let guard = 0;
      while (mega.activeQuests.filter(Boolean).length < slots && guard < 8) {
        guard += 1;
        const feasibleWords = this.getFeasibleWords();
        const extra = window.CuddleQuestBook?.createQuest({
          feasibleWords,
          secret: this.state.secret,
          history: this.state.history,
          knownAbsent: this.state.knownAbsent,
          knownPresent: this.state.knownPresent,
          revealedPositions: this.state.revealedPositions,
          rareLetters: this.getRareLetters(),
          random: this.random
        });
        if (!extra) break;
        mega.activeQuests.push(extra);
      }
    } else if (!this.state.activeQuest) {
      // No quest on this guess; a lasting one (Lasting Quests) stays open.
      const lasting = mega.questPersistsForRound ? mega.activeQuests.slice(1).filter(Boolean) : [];
      mega.activeQuests = lasting.length ? [null].concat(lasting) : [];
    }
    this.state.activeQuests = mega.activeQuests.filter(Boolean).slice();
  };

  function handleExtraQuestCompletion(game, quest, entry) {
    const mega = ensureMega(game);
    const state = game.state;
    entry.extraQuestsCompleted = entry.extraQuestsCompleted || [];
    entry.extraQuestsCompleted.push(quest.title);

    if (game.isBossRound() || state.status === "lost" || state.status === "won" || state.pendingRoundEnd) {
      const questBonus = Number(state.upgrades.questPoints) || 0;
      if (questBonus > 0) {
        state.score += questBonus;
        state.roundScore += questBonus;
      }
      return;
    }
    if (state.status === "questReward") {
      mega.pendingExtraQuestRewards.push(quest.id);
      return;
    }
    if (state.status === "playing") {
      state.status = "questReward";
      state.questRewardChoices = window.CuddleQuestBook?.rewardChoices(3, game.random) || [];
      state.questRewardRefreshesLeft = state.upgrades.questRefreshes;
      state.questRewardPicksRemaining = state.upgrades.questDoublePick ? 2 : 1;
    }
  }

  const composedChooseQuestReward = CuddleGame.prototype.chooseQuestReward;
  CuddleGame.prototype.chooseQuestReward = function chooseQuestRewardMega(rewardId) {
    const mega = ensureMega(this);
    const result = composedChooseQuestReward.call(this, rewardId);
    if (result?.ok && this.state.status === "playing" && mega.pendingExtraQuestRewards.length) {
      mega.pendingExtraQuestRewards.shift();
      this.state.status = "questReward";
      this.state.questRewardChoices = window.CuddleQuestBook?.rewardChoices(3, this.random) || [];
      this.state.questRewardRefreshesLeft = this.state.upgrades.questRefreshes;
      this.state.questRewardPicksRemaining = this.state.upgrades.questDoublePick ? 2 : 1;
      this.save();
    }
    return result;
  };

  // A boss curse that masks the next guess marks its tiles before that
  // guess is entered, just like a boss's own mask. The preview wears the
  // same stand-in boss submitDraft below scores the guess through, so the
  // marked tiles are exactly the ones that come back hidden.
  const baseMaskSpanPreview = CuddleGame.prototype.maskSpanPreview;
  function stageMaskPreview(game) {
    if (game.state?.boss?.__umtSynthetic) return null;
    const used = Number(game.state.guessesUsed || 0);
    const synthetic = window.CuddleRebalanceV5?.syntheticBossForGuess?.(game, used);
    if (!synthetic) return null;
    const own = game.state.boss || null;
    game.state.boss = Object.assign({}, own, synthetic);
    let indices;
    try {
      indices = game.maskSpanFor(synthetic.id, used);
    } finally {
      game.state.boss = own;
    }
    return indices.length ? { effectId: synthetic.id, title: RATCHET_LABEL[synthetic.id] || "", icon: "", indices } : null;
  }
  // Which tiles of guess `guessIndex` (0-based) a curse, the stage's
  // challenge or mixed boss, or the boss's own window will mark -- for
  // anything that must stay off them, like special squares.
  CuddleGame.prototype.maskedColumnsForGuess = function maskedColumnsForGuess(guessIndex) {
    const state = this.state;
    if (!state) return [];
    const withBoss = (stand, id) => {
      const own = state.boss;
      state.boss = stand;
      try {
        return this.maskSpanFor(id, guessIndex);
      } finally {
        state.boss = own;
      }
    };
    const ratchet = plannedRatchetForGuess(this, guessIndex + 1);
    if (ratchet && MASK_KINDS.has(ratchet.bossId)) {
      return withBoss(Object.assign({}, state.boss, {
        id: ratchet.bossId,
        hiddenIndex: ratchet.hiddenIndex,
        hiddenIndices: ratchet.hiddenIndices
      }), ratchet.bossId);
    }
    const synthetic = window.CuddleRebalanceV5?.syntheticBossForGuess?.(this, guessIndex);
    if (synthetic) return withBoss(Object.assign({}, state.boss, synthetic), synthetic.id);
    const boss = state.boss;
    if (boss && !Array.isArray(boss.plan)) {
      const turns = Number(boss.turns) || 0;
      const delay = freeOpeners(this);
      if (guessIndex >= delay && (WHOLE_ROUND_BOSSES.has(boss.id) || turns <= 0 || guessIndex < turns + delay)) {
        return this.maskSpanFor(boss.id, guessIndex);
      }
    }
    return [];
  };

  CuddleGame.prototype.maskSpanPreview = function maskSpanPreviewWithRatchet() {
    const mega = ensureMega(this);
    if (mega.ratchetSwapInFlight || this.state?.status !== "playing") return baseMaskSpanPreview.call(this);
    const ratchet = plannedRatchetForGuess(this, Number(this.state.guessesUsed || 0) + 1);
    if (!ratchet || !MASK_KINDS.has(ratchet.bossId)) return stageMaskPreview(this) || baseMaskSpanPreview.call(this);
    const own = this.state.boss || null;
    this.state.boss = Object.assign({}, own, {
      id: ratchet.bossId,
      hiddenIndex: ratchet.hiddenIndex,
      hiddenIndices: ratchet.hiddenIndices
    });
    let indices;
    try {
      indices = this.maskSpanFor(ratchet.bossId, Number(this.state.guessesUsed) || 0);
    } finally {
      this.state.boss = own;
    }
    if (!indices.length) return baseMaskSpanPreview.call(this);
    return { effectId: ratchet.bossId, title: RATCHET_LABEL[ratchet.bossId] || "", icon: "", indices };
  };

  // ------------------------------------------------------------------
  // submitDraft: joker resolution, the ratchet's per-guess effects, the
  // green-letter-count reward, the two new bosses' one-shot decline
  // punishments, and evaluating any concurrent quests beyond the primary.
  // ------------------------------------------------------------------
  const composedSubmitDraft = CuddleGame.prototype.submitDraft;
  CuddleGame.prototype.submitDraft = function submitDraftMega() {
    const mega = ensureMega(this);
    const rawWord = this.getDraftWord();
    const enduranceGuess = window.CuddleRebalanceV5?.planEffect?.(this, Number(this.state.guessesUsed || 0)) === "questEndurance";

    let jokerLetter = null;
    let jokerIndex = -1;
    let jokerCardResolved = null;
    if (rawWord.length === 5 && rawWord.includes(JOKER_GLYPH)) {
      const resolution = resolveJokerWord(this, rawWord);
      if (!resolution) return { ok: false, error: "No letter completes that into a real word." };
      // Captured before resolution overwrites the hand card's glyph below --
      // it's the only place the joker's column survives past this point,
      // and the board tile rendering needs it to mark that tile as a joker.
      jokerIndex = rawWord.indexOf(JOKER_GLYPH);
      const jokerDraftCard = this.getDraftCards().find(card => card.glyph === JOKER_GLYPH);
      const jokerHandCard = jokerDraftCard && this.state.hand.find(card => card.id === jokerDraftCard.id);
      if (jokerHandCard) {
        jokerHandCard.glyph = resolution.letter;
        jokerCardResolved = jokerHandCard;
      }
      jokerLetter = resolution.letter;
    }

    const secretForThisGuess = this.state.secret;
    const nextGuessIndex = Number(this.state.guessesUsed || 0) + 1;
    // ratchetRowPlan has already placed this round's ratchets on guesses
    // the boss/challenge does not already spoil, so reaching one here can
    // never double up on a guess that is masked for another reason.
    const ratchet = plannedRatchetForGuess(this, nextGuessIndex);

    let ratchetBossSwap;
    let sawMaskRatchet = false;
    if (ratchet && MASK_KINDS.has(ratchet.bossId)) {
      sawMaskRatchet = true;
      mega.ratchetSwapInFlight = true;
      ratchetBossSwap = this.state.boss || null;
      // Spread the boss being displaced so its identity survives the swap:
      // on a boss stage that keeps gate/title present, so isBossRound()
      // stays true and the stage's own pass/fail rules still apply while
      // this one guess wears the ratchet's mask.
      this.state.boss = Object.assign({}, ratchetBossSwap, {
        id: ratchet.bossId,
        turns: 999,
        hiddenIndex: ratchet.hiddenIndex,
        hiddenIndices: ratchet.hiddenIndices
      }, ratchetBossSwap && ratchetBossSwap.gate ? { isGateBoss: true } : {});
    }
    const ratchetStandIn = sawMaskRatchet ? this.state.boss : null;

    const extrasBefore = mega.activeQuests.slice(1).filter(Boolean);
    const primaryQuestBefore = this.state.activeQuest || null;
    const questKnowledgeSnapshot = {
      knownAbsent: (this.state.knownAbsent || []).slice(),
      knownPresent: (this.state.knownPresent || []).slice(),
      revealedPositions: (this.state.revealedPositions || []).slice()
    };
    const historySnapshotForExtras = (this.state.history || []).slice();

    // finally, not a plain statement after the call: a throw from deeper in
    // the chain used to leave the synthetic mask boss installed as if it were
    // the stage's own, and now would also leave the row plan frozen.
    let result;
    try {
      result = composedSubmitDraft.call(this);
    } finally {
      // A guess that didn't go through (a rule, a check further in) leaves
      // the Joker a Joker: otherwise it stayed the letter it was about to
      // be, a second copy of that letter in the hand.
      if (jokerCardResolved && !result?.ok && jokerCardResolved.source === "joker") {
        jokerCardResolved.glyph = JOKER_GLYPH;
      }
      if (sawMaskRatchet) {
        // Only if the stand-in is still there: a guess that wins a boss
        // fight clears state.boss, and restoring then revived the beaten
        // boss.
        if (this.state.boss === ratchetStandIn) this.state.boss = ratchetBossSwap;
        mega.ratchetSwapInFlight = false;
      }
    }

    if (!result?.ok) return result;

    const entry = this.state.history[this.state.history.length - 1];

    // Lasting Quests: a missed quest stays open for the rest of the stage,
    // beside the next one rather than in its place -- it moves to the
    // second slot (mega.activeQuests[1]), so new quests still come on
    // their guesses and two can be open at once. The second slot holds the
    // latest missed quest.
    const lastingMissed = mega.questPersistsForRound && primaryQuestBefore && entry && !entry.questComplete
      && this.state.status === "playing" && !this.isBossRound() ? primaryQuestBefore : null;

    if (jokerLetter && entry) {
      entry.jokerLetter = jokerLetter;
      entry.jokerRevealed = true;
      entry.jokerIndex = jokerIndex;
      this.state.lastMessage = `${this.state.lastMessage || ""} Joker resolved to ${jokerLetter}.`.trim();
    }

    if (ratchet && ratchet.bossId === "quickMode" && entry && !this.isBossRound()) {
      const delta = Number(entry.scoreDelta || 0);
      if (delta) {
        this.state.score -= delta;
        this.state.roundScore -= delta;
        entry.scoreDelta = 0;
        entry.ratchetZeroed = true;
        this.state.lastMessage = `${this.state.lastMessage || ""} Boss curse (Quick Mode): that guess scored 0.`.trim();
      }
    }

    // Gated on entry.questId (real evidence a quest was actually active for
    // THIS guess) rather than the "did I force one" bookkeeping flag alone
    // -- _beginRound's own internal _ensureQuestForNextGuess() call (which
    // can set that flag) always gets its result wiped by V2's "the quest
    // for guess one is only generated after dismissRoundIntro" reset, and
    // relying on the flag surviving that wipe intact proved fragile. This
    // reads what actually happened on the submitted guess instead.
    if (ratchet && ratchet.bossId === "questTrial" && entry
        && entry.questId && !entry.questComplete && !this.isBossRound()) {
      const penalty = Math.min(RATCHET_QUEST_PENALTY, this.state.score);
      if (penalty > 0) {
        this.state.score -= penalty;
        entry.ratchetQuestPenalty = penalty;
        this.state.lastMessage = `${this.state.lastMessage || ""} Boss curse (Quest Trial): -${penalty} points.`.trim();
      }
    }
    if (mega.ratchetForcedQuestGuessIndex === nextGuessIndex) mega.ratchetForcedQuestGuessIndex = null;

    if (mega.greenCountUnlocked && entry && Array.isArray(entry.feedback) && typeof entry.word === "string") {
      const counts = {};
      const countYellows = Number(mega.greenCountLevel) >= 2;
      const shownTiles = Array.isArray(entry.shownFeedback) && entry.shownFeedback.length ? entry.shownFeedback : entry.feedback;
      entry.feedback.forEach((tile, index) => {
        if (tile !== "green" && !(countYellows && tile === "yellow" && shownTiles[index] === "yellow")) return;
        const letter = entry.word[index];
        counts[letter] = secretForThisGuess.split("").filter(l => l === letter).length;
      });
      if (Object.keys(counts).length) entry.greenLetterCounts = counts;
    }

    if (extrasBefore.length && entry) {
      const remaining = [];
      extrasBefore.forEach(quest => {
        const completed = Boolean(window.CuddleQuestBook?.evaluateQuest(quest, {
          word: entry.word,
          feedback: entry.feedback,
          history: historySnapshotForExtras,
          knownAbsent: questKnowledgeSnapshot.knownAbsent,
          knownPresent: questKnowledgeSnapshot.knownPresent,
          revealedPositions: questKnowledgeSnapshot.revealedPositions,
          rareLetters: quest.rareLetters || []
        }));
        if (completed) {
          handleExtraQuestCompletion(this, quest, entry);
        } else if (mega.questPersistsForRound) {
          remaining.push(quest);
        }
      });
      const kept = lastingMissed ? [lastingMissed] : remaining.slice(-1);
      mega.activeQuests = [this.state.activeQuest || null, ...kept];
    } else {
      mega.activeQuests = [this.state.activeQuest || null].concat(lastingMissed ? [lastingMissed] : mega.activeQuests.slice(1).filter(Boolean));
    }
    this.state.activeQuests = mega.activeQuests.filter(Boolean).slice();

    if (((this.isBossRound() && this.state.boss?.id === "questEndurance") || enduranceGuess)
        && entry && entry.questId && !entry.questComplete) {
      enduranceNextGuessPenalty(this, mega);
      this.state.lastMessage = `${this.state.lastMessage || ""} Endurance Trial: 1 card fewer for your next guess.${trimHandToLimit(this)}`.trim();
    }
    if (entry && entry.questId && !entry.questComplete && !this.isBossRound()) {
      const enduranceDebuff = plannedRatchetForGuess(this, this.state.guessesUsed);
      if (enduranceDebuff?.bossId === "questEndurance") {
        enduranceNextGuessPenalty(this, mega);
        this.state.lastMessage = `${this.state.lastMessage || ""} Boss curse (Endurance Trial): 1 card fewer for your next guess.${trimHandToLimit(this)}`.trim();
      }
    }

    refreshMegaSynergies(this, true);
    claimMilestoneIfDue(this);
    this.save();
    return result;
  };

  // ------------------------------------------------------------------
  // Synergies: interactive bonuses that only exist once two specific
  // prior picks are both owned. Surfaced through the same
  // state.synergyNotice toast the V3 layer already renders and lets the
  // player dismiss (dismissSynergyNotice).
  // ------------------------------------------------------------------
  // Combos are retired: none unlocks, and one a save already earned (Joker
  // Quest: a Joker for every finished quest) no longer pays.
  const MEGA_SYNERGIES = [];

  // Previews, for a reward/upgrade CARD still in the picker, whether taking
  // it would complete one of the two synergy pairs above -- i.e. the other
  // half is already owned and this pick is the one that's missing. Only
  // meaningful for the specific reward ids each synergy's test() actually
  // reads (see _applyRewardEffect/mega upgrade handling for where each id
  // sets the state a test() checks); every other reward previews as null.
  function rewardInteractionSynergy(_game, _optionId) {
    return null;
  }

  function refreshMegaSynergies(game, announce) {
    const mega = ensureMega(game);
    const owned = new Set(mega.unlockedSynergies);
    const unlocked = MEGA_SYNERGIES.filter(definition => !owned.has(definition.id) && definition.test(game));
    if (!unlocked.length) return [];
    unlocked.forEach(definition => {
      owned.add(definition.id);
    });
    mega.unlockedSynergies = [...owned];
    if (announce) {
      game.state.synergyNotice = {
        icon: "✨",
        title: unlocked.length === 1 ? "Bonus combination unlocked" : "Bonus combinations unlocked",
        message: unlocked.map(item => `${item.icon} ${item.title}: ${item.description}`).join(" ")
      };
    }
    return unlocked;
  }

  // ------------------------------------------------------------------
  // Display: rules summary + "current modifications" (shown on the round
  // intro screen and the upgrade-screen details).
  // ------------------------------------------------------------------
  const composedRulesSummary = CuddleGame.prototype.getRulesSummary;
  CuddleGame.prototype.getRulesSummary = function getRulesSummaryMega() {
    const summary = composedRulesSummary.call(this);
    // One quest at a time: Quest Cadence adds quest guesses, not slots.
    summary.questSlots = 1;
    return summary;
  };

  const composedCurrentModifications = CuddleGame.prototype.getCurrentModifications;
  CuddleGame.prototype.getCurrentModifications = function getCurrentModificationsMega() {
    const mega = ensureMega(this);
    const lines = composedCurrentModifications.call(this).filter(line => !String(line).startsWith("No run upgrades yet"));
    if (mega.difficulty && mega.difficulty !== "hard") {
      lines.push(`Difficulty: ${mega.difficulty === "easy" ? "Tutorial" : mega.difficulty[0].toUpperCase() + mega.difficulty.slice(1)}`);
    }
    if (mega.extraGuesses) lines.push(`+${mega.extraGuesses} guess${mega.extraGuesses === 1 ? "" : "es"} every round`);
    if (mega.questPersistsForRound) lines.push("Missed quests stay open for the rest of the stage, beside the next one");
    if (Number(mega.jokerPerRoundBonus || 0) > 0) {
      lines.push(`🃏 +${mega.jokerPerRoundBonus} joker charge${mega.jokerPerRoundBonus === 1 ? "" : "s"} every round`);
    }
    if (Number(mega.jokerCharges || 0) > 0) lines.push(`🃏 Joker charges: ${mega.jokerCharges}`);
    if (Number(mega.questRerollCharges || 0) > 0) lines.push(`🔄 Quest reroll charges: ${mega.questRerollCharges}`);
    if (mega.greenCountUnlocked) lines.push("Green tiles show letter counts");
    // Report the guess a ratchet actually lands on this round, not the one
    // it was rolled for: ratchetRowPlan slides it off any guess the stage's
    // own boss or challenge already spoils, so the rolled number is only the
    // starting preference. Outside a live round there is no plan to read and
    // the rolled number is the honest answer.
    const livePlan = this.state?.status === "playing" ? ratchetRowPlan(this) : null;
    const landedRow = {};
    Object.keys(livePlan || {}).forEach(row => { landedRow[livePlan[row]] = Number(row); });
    (mega.ratchetDebuffs || []).forEach(debuff => {
      const label = RATCHET_LABEL[debuff.bossId] || debuff.bossId;
      const row = livePlan ? landedRow[debuff.guessIndex] : debuff.guessIndex;
      lines.push(row
        ? `Boss curse: guess ${row} carries ${label}`
        : `Boss curse: ${label} (no room on this stage)`);
    });
    return lines.length ? lines : ["No run upgrades yet; base Cuddle rules are active."];
  };

  window.CuddleEngine = Object.freeze({
    ...Engine,
    CUDDLE_JOKER_GLYPH: JOKER_GLYPH,
    rewardInteractionSynergy,
    // The single answer to "which ratchet debuff spoils guess N of this
    // round" (N is 1-based). Everything that acts on a ratchet goes through
    // this, so the icon a row shows in the margin and the effect the engine
    // applies to that row can never disagree -- they are the same lookup.
    ratchetForGuess: plannedRatchetForGuess
  });
}());
/* UMT_CUDDLE_EXPANSION_V1: ENGINE END */
