/* CUDDLE_MONEY_MODE v1
 * Add-on loaded after cuddle-engine.js, cuddle-campaign.js, and cuddle-ui.js.
 * Keeps the legacy state.score field for save/shop compatibility, but treats
 * it as spendable money and removes score thresholds from round progression.
 */
(function installCuddleMoneyMode() {
  "use strict";

  var Engine = window.CuddleEngine;
  if (!Engine || !Engine.CuddleGame) {
    console.error("Cuddle Money Mode: CuddleEngine was not available.");
    return;
  }

  var Game = Engine.CuddleGame;
  var proto = Game.prototype;
  if (proto.__cuddleMoneyModeInstalled) return;
  Object.defineProperty(proto, "__cuddleMoneyModeInstalled", {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false
  });

  var MODE_KEY = "cuddleMoneyMode";
  var MODE_VERSION = 1;
  var activeGame = null;
  var uiObserver = null;
  var uiQueued = false;
  var payoutRunning = false;
  var runningPayoutPayload = null;
  var clockHandle = null;
  var clockKey = "";
  var clockDeadline = 0;

  // Main tuning knobs. Edit these values after applying the patch if you want
  // more/fewer offers, faster payouts, or a different reward curve.
  var CONFIG = Object.freeze({
    challengeChance: Object.freeze({ easy: 0.40, medium: 0.46, hard: 0.52 }),
    challengePityAfterMisses: 2,
    rewardPerCompletedRound: 2,
    difficultyRewardBonus: Object.freeze({ easy: 0, medium: 2, hard: 4 }),
    minimumGuessCap: 4,
    // Slow enough that the wallet visibly climbs and each row gets its own
    // beat, rather than the total just jumping -- see cuddleMoneyRowRing in
    // cuddle-money-mode.css, which is timed to last exactly one row here.
    payoutRowPauseMs: 111,
    payoutBankDurationMs: 277,
    // The rows share about this much time in all, so a long stage counts
    // each row faster and the cash-out lasts about as long either way.
    // Each row still gets between payoutRowMinMs and payoutRowMaxMs.
    payoutRowsTotalMs: 1550,
    payoutRowMinMs: 150,
    payoutRowMaxMs: 388,
    payoutCoinCount: 8
  });

  var CHALLENGES = [
    {
      id: "pocketTally",
      icon: "\uD83D\uDD22",
      title: "Pocket Tally",
      effect: "countOnly",
      turns: 2,
      baseReward: 16,
      description: "For the first two guesses, the marked tiles show only how many of them are green and yellow, not which. The rest of the row reports normally."
    },
    {
      id: "foggedSlot",
      icon: "\uD83C\uDF2B\uFE0F",
      title: "Fogged Slot",
      effect: "hideFeedback",
      turns: 2,
      baseReward: 12,
      description: "One marked tile position is hidden on each of your first two guesses."
    },
    {
      id: "blueHaze",
      icon: "\uD83D\uDD35",
      title: "Blue Haze",
      effect: "blueMode",
      turns: 2,
      baseReward: 14,
      description: "For two guesses, a green or yellow on the marked tiles appears blue, so you know the letter is present but not whether it is placed correctly. The rest of the row reports normally."
    },
    {
      id: "singleLie",
      icon: "\uD83C\uDFAD",
      title: "One Little Lie",
      effect: "singleLie",
      turns: 1,
      baseReward: 10,
      description: "The marked tiles on your opening guess lie about their colour, and those letters stay unconfirmed on your hand until a later guess clears them. The rest of the row reports normally."
    },
    {
      id: "lockedOpener",
      icon: "\uD83D\uDD12",
      title: "Locked Opener",
      effect: "mulliganLock",
      turns: 1,
      baseReward: 8,
      description: "You cannot use a mulligan before submitting your first guess."
    },
    {
      id: "fiveGuessSprint",
      icon: "\uD83C\uDFC1",
      title: "Guess Sprint",
      effect: "guessCap",
      turns: 0,
      baseReward: 18,
      description: "Solve this Cuddle within the world's guess limit -- 6 guesses in world one, 5 in world two, 4 in world three -- or the run is lost."
    },
    {
      id: "vowelBudget",
      icon: "AEIOU",
      title: "Vowel Budget",
      effect: "vowelBudget",
      turns: 2,
      limit: 2,
      baseReward: 10,
      description: "Each of your first two guesses may contain at most two vowels."
    },
    {
      id: "cleanLetters",
      icon: "ABCDE",
      title: "Clean Letters",
      effect: "uniqueLetters",
      turns: 1,
      baseReward: 9,
      description: "Your opening guess must use five different letters."
    },
    {
      id: "quickStart",
      icon: "\u23F1\uFE0F",
      title: "Quick Start",
      effect: "clock",
      turns: 2,
      seconds: 50,
      baseReward: 15,
      description: "You have 50 seconds for each of the first two guesses. A timeout spends the guess."
    }
  ];

  // Challenge effects the engine knows how to mask a row with. The rest
  // (guessCap, vowelBudget, uniqueLetters, mulliganLock, clock) constrain
  // the round or the word, never the feedback colours.
  var MASKING_EFFECTS = {
    countOnly: true,
    delayedFeedback: true,
    hideFeedback: true,
    hiddenMargins: true,
    blueMode: true,
    fakeFeedback: true,
    singleLie: true,
    arrowMode: true
  };

  function asNumber(value, fallback) {
    var number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function asInteger(value, fallback) {
    return Math.trunc(asNumber(value, fallback));
  }

  function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function replaceCharacter(character) {
      return {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        "\"": "&quot;",
        "'": "&#039;"
      }[character];
    });
  }

  // Wraps a "$5"/"+$5"/"-$1" dollar figure inside already-escaped text in a
  // gold span, so a reward's actual payoff reads at a glance instead of
  // blending into the surrounding description. Call AFTER escapeHtml (the
  // "$" it looks for survives escaping unchanged).
  function goldenMoney(escapedHtml) {
    return String(escapedHtml == null ? "" : escapedHtml).replace(
      /[+-]?\$\d[\d,]*/g,
      function wrap(match) { return "<span class=\"cuddle-money-figure\">" + match + "</span>"; }
    );
  }

  function formatMoney(value) {
    var amount = Math.round(asNumber(value, 0));
    var sign = amount < 0 ? "-" : "";
    return sign + "$" + Math.abs(amount).toLocaleString();
  }

  function formatDelta(value) {
    var amount = Math.round(asNumber(value, 0));
    if (amount > 0) return "+$" + amount.toLocaleString();
    if (amount < 0) return "-$" + Math.abs(amount).toLocaleString();
    return "+$0";
  }

  // Points counterparts of the two above -- everything in this payout
  // screen that isn't a challenge's own reward (a genuine Money grant,
  // still formatted with formatMoney/formatDelta) is the round's ordinary
  // score: tile rates, per-row increments, the stage-bonus lines, and the
  // round/boss total.
  function formatPoints(value) {
    var amount = Math.round(asNumber(value, 0));
    var sign = amount < 0 ? "-" : "";
    return sign + Math.abs(amount).toLocaleString() + " pts";
  }

  function formatPointsDelta(value) {
    var amount = Math.round(asNumber(value, 0));
    if (amount > 0) return "+" + amount.toLocaleString();
    if (amount < 0) return "-" + Math.abs(amount).toLocaleString();
    return "+0";
  }

  function randomFor(game) {
    try {
      if (game && typeof game.random === "function") return game.random();
    } catch (error) {
      console.warn("Cuddle Money Mode: seeded random failed; using Math.random.", error);
    }
    return Math.random();
  }

  function shuffled(items, game) {
    var copy = items.slice();
    for (var index = copy.length - 1; index > 0; index -= 1) {
      var target = Math.floor(randomFor(game) * (index + 1));
      var temporary = copy[index];
      copy[index] = copy[target];
      copy[target] = temporary;
    }
    return copy;
  }

  function defaultModeState(existingRun) {
    return {
      version: MODE_VERSION,
      starterRewardPending: false,
      starterRewardClaimed: Boolean(existingRun),
      starterRewardChoices: [],
      starterRewardId: null,
      // "boss" (the shared reward book, all other difficulties) or "normal"
      // (hard mode -- see starterRewardChoices).
      starterRewardSource: "boss",
      challengeOffer: null,
      activeChallenge: null,
      lastRoundKey: null,
      noOfferStreak: 0,
      recentChallengeIds: [],
      acceptedChallenges: 0,
      declinedChallenges: 0,
      completedChallenges: 0,
      failedChallenges: 0,
      roundStartingMoney: 0,
      pendingPayout: null,
      lastAnimatedPayoutId: null
    };
  }

  function migrateFirstBossGate(state) {
    if (!state) return;
    if (Array.isArray(state.bossGatesDone)) {
      state.bossGatesDone = state.bossGatesDone.map(function renameGate(gate) {
        return gate === "before-4" ? "before-3" : gate;
      });
      state.bossGatesDone = state.bossGatesDone.filter(function uniqueGate(gate, index, gates) {
        return gates.indexOf(gate) === index;
      });
    }
    if (Array.isArray(state.bossOffer)) {
      state.bossOffer = state.bossOffer.map(function renameOffer(option) {
        return option && option.gate === "before-4" ? Object.assign({}, option, { gate: "before-3" }) : option;
      });
    }
    if (state.boss && state.boss.gate === "before-4") state.boss.gate = "before-3";
    if (state.lastClearedBossGate === "before-4") state.lastClearedBossGate = "before-3";
  }

  function ensureMode(game) {
    if (!game || !game.state) return null;
    var state = game.state;
    var mode = state[MODE_KEY];
    if (!mode || typeof mode !== "object") {
      mode = defaultModeState(true);
      state[MODE_KEY] = mode;
    }
    var defaults = defaultModeState(true);
    Object.keys(defaults).forEach(function fillDefault(key) {
      if (!(key in mode)) mode[key] = defaults[key];
    });
    mode.version = MODE_VERSION;
    mode.starterRewardPending = Boolean(mode.starterRewardPending);
    mode.starterRewardClaimed = Boolean(mode.starterRewardClaimed);
    mode.starterRewardChoices = Array.isArray(mode.starterRewardChoices) ? mode.starterRewardChoices : [];
    mode.starterRewardSource = mode.starterRewardSource === "normal" ? "normal" : "boss";
    mode.recentChallengeIds = Array.isArray(mode.recentChallengeIds) ? mode.recentChallengeIds.slice(-3) : [];
    mode.noOfferStreak = Math.max(0, asInteger(mode.noOfferStreak, 0));
    mode.acceptedChallenges = Math.max(0, asInteger(mode.acceptedChallenges, 0));
    mode.declinedChallenges = Math.max(0, asInteger(mode.declinedChallenges, 0));
    mode.completedChallenges = Math.max(0, asInteger(mode.completedChallenges, 0));
    mode.failedChallenges = Math.max(0, asInteger(mode.failedChallenges, 0));
    migrateFirstBossGate(state);
    return mode;
  }

  function resetModeForNewRun(game) {
    var state = game.state;
    var mode = defaultModeState(false);
    // A run starts with a free Upgrade Pack (cuddle-packs.js) instead of a
    // pick of three (its size just below).
    mode.starterRewardPending = false;
    mode.starterRewardClaimed = true;
    mode.starterRewardChoices = [];
    var difficulty = String((state.megaState && state.megaState.difficulty) || state.difficulty || "").toLowerCase();
    state.umtPackOffer = {
      id: (window.CuddleSeed ? window.CuddleSeed.text(state) : (state.runId || "run")) + ":starter-pack",
      // Easy starts small (2 Commons), so a new player meets badges one or
      // two at a time; Medium and Hard get two cards, an Epic and a Common,
      // two Rares, or a Legendary and a Common (cuddle-packs.js).
      size: difficulty === "hard" || difficulty === "medium" ? "hardStarter" : "small",
      price: 0,
      world: 1,
      starter: true,
      cards: null
    };
    mode.roundStartingMoney = asNumber(state.score, 0) - asNumber(state.roundScore, 0);
    mode.roundStartingCash = asNumber(state.cuddleMoney, 0);
    mode.lastRoundKey = [state.runId, state.round, state.secret].join(":");
    state[MODE_KEY] = mode;
    migrateFirstBossGate(state);
    return mode;
  }

  function challengeReward(game, definition) {
    var round = Math.max(1, asInteger(game.state && game.state.round, 1));
    var difficulty = String(game.state && game.state.megaState && game.state.megaState.difficulty || "hard");
    var difficultyBonus = asInteger(CONFIG.difficultyRewardBonus[difficulty], CONFIG.difficultyRewardBonus.hard);
    return Math.max(1, asInteger(definition.baseReward, 8)
      + Math.max(0, round - 1) * CONFIG.rewardPerCompletedRound
      + difficultyBonus);
  }

  function maybeOfferChallenge(game, mode) {
    var state = game.state;
    if (!state || game.isBossRound() || state.round < 2 || state.status !== "playing") return;
    var roundKey = [state.runId, state.round, state.secret].join(":");
    if (mode.lastRoundKey === roundKey) return;
    mode.lastRoundKey = roundKey;
    mode.challengeOffer = null;
    mode.activeChallenge = null;
    mode.roundStartingMoney = asNumber(state.score, 0) - asNumber(state.roundScore, 0);
    mode.roundStartingCash = asNumber(state.cuddleMoney, 0);

    var difficulty = String(state.megaState && state.megaState.difficulty || "hard");
    var chance = asNumber(CONFIG.challengeChance[difficulty], CONFIG.challengeChance.hard);
    var shouldOffer = mode.noOfferStreak >= CONFIG.challengePityAfterMisses || randomFor(game) < chance;
    if (!shouldOffer) {
      mode.noOfferStreak += 1;
      return;
    }

    mode.noOfferStreak = 0;
    var recent = new Set(mode.recentChallengeIds || []);
    var pool = CHALLENGES.filter(function notRecent(challenge) {
      return !recent.has(challenge.id);
    });
    if (!pool.length) pool = CHALLENGES.slice();
    var definition = pool[Math.floor(randomFor(game) * pool.length)] || CHALLENGES[0];
    var offer = Object.assign({}, definition, {
      reward: challengeReward(game, definition),
      offeredRound: state.round,
      hiddenIndex: Math.floor(randomFor(game) * 5),
      fakeIndex: Math.floor(randomFor(game) * 5)
    });
    mode.challengeOffer = offer;
    mode.recentChallengeIds = mode.recentChallengeIds.concat(offer.id).slice(-3);
  }

  function activateGame(game) {
    if (!game || !game.state) return;
    activeGame = game;
    ensureMode(game);
    queueUiEnhancement();
  }

  function saveGame(game) {
    try {
      if (game && typeof game.save === "function") game.save();
    } catch (error) {
      console.warn("Cuddle Money Mode: save failed.", error);
    }
  }

  function requestRender(game) {
    queueUiEnhancement();
    try {
      window.dispatchEvent(new CustomEvent("cuddle:campaign-update", {
        detail: { runId: game && game.state ? game.state.runId : null }
      }));
    } catch (error) {
      console.warn("Cuddle Money Mode: UI update event failed.", error);
    }
  }

  function acceptChallenge(game) {
    var mode = ensureMode(game);
    if (!mode || !mode.challengeOffer || mode.activeChallenge) {
      return { ok: false, error: "No mini challenge is waiting." };
    }
    var challenge = Object.assign({}, mode.challengeOffer, { accepted: true });
    mode.challengeOffer = null;
    mode.activeChallenge = challenge;
    mode.acceptedChallenges += 1;
    if (challenge.effect === "guessCap" && typeof game._applyStrictGuessLimit === "function") {
      // Solve inside the world's guess window (6/5/4) or the run is lost --
      // this used to take one row off the board, which on a normal stage
      // (no guess cap) didn't actually limit anything.
      game._applyStrictGuessLimit();
    }
    game.state.lastMessage = challenge.title + " accepted. Solve the Cuddle to collect " + formatMoney(challenge.reward) + ".";
    saveGame(game);
    requestRender(game);
    return { ok: true };
  }

  function declineChallenge(game) {
    var mode = ensureMode(game);
    if (!mode || !mode.challengeOffer) {
      return { ok: false, error: "No mini challenge is waiting." };
    }
    var title = mode.challengeOffer.title;
    mode.challengeOffer = null;
    mode.declinedChallenges += 1;
    game.state.lastMessage = title + " declined. The round uses its normal rules.";
    saveGame(game);
    requestRender(game);
    return { ok: true };
  }

  function applyStarterRewardNow(game, rewardId) {
    var state = game.state;
    var beforeAllowance = typeof game.getMulliganAllowance === "function"
      ? asInteger(game.getMulliganAllowance(), asInteger(state.mulligansLeft, 0))
      : asInteger(state.mulligansLeft, 0);
    var message = typeof game._applyBossReward === "function" ? game._applyBossReward(rewardId) : "";

    if (rewardId === "doubleMulligans" && typeof game.getMulliganAllowance === "function") {
      var afterAllowance = asInteger(game.getMulliganAllowance(), beforeAllowance);
      state.mulligansLeft = asInteger(state.mulligansLeft, 0) + Math.max(0, afterAllowance - beforeAllowance);
    }
    if (rewardId === "openingClue" && typeof game._applyOpeningClue === "function") {
      var clueMessage = game._applyOpeningClue();
      if (clueMessage) message = (message + " " + clueMessage).trim();
    }
    if (rewardId === "freeVowelSweep" && typeof game._applyFreeVowelSweep === "function") {
      var sweepMessage = game._applyFreeVowelSweep();
      if (sweepMessage) message = (message + " " + sweepMessage).trim();
    }
    return message;
  }

  proto.chooseCuddleStarterReward = function chooseCuddleStarterReward(rewardId) {
    activateGame(this);
    var mode = ensureMode(this);
    var reward = mode && mode.starterRewardChoices.find(function matchingReward(choice) {
      return choice && choice.id === rewardId;
    });
    if (!mode || !mode.starterRewardPending || !reward) {
      return { ok: false, error: "That Starting Bonus is not available." };
    }

    // Hard mode's Starting Bonus comes from the ordinary round-clear catalog
    // (see starterRewardChoices), which applies through _grantUpgradeChoice
    // (routes through the real chooseUpgrade chain so every layer's own
    // catalog ids -- not just the base ones -- apply correctly) rather than
    // _applyBossReward -- the two pools don't share an id space.
    var message;
    var history = this.state.rewardBookHistory;
    var ledgerBefore = Array.isArray(history) ? history.length : 0;
    if (mode.starterRewardSource === "normal" && typeof this._grantUpgradeChoice === "function") {
      var applied = this._grantUpgradeChoice(reward);
      if (!applied.ok) return applied;
      message = "";
    } else {
      message = applyStarterRewardNow(this, reward.id);
    }
    mode.starterRewardPending = false;
    mode.starterRewardClaimed = true;
    mode.starterRewardId = reward.id;
    mode.starterRewardChoices = [];
    this.state.lastMessage = "Starting Bonus: " + reward.title + ". " + (message || reward.description);
    this.state.bossRewardNotice = {
      icon: reward.icon || "\uD83C\uDF81",
      title: reward.title,
      message: message || reward.description,
      bossTitle: "Starting Bonus"
    };
    // The ordinary pick chain above already records the reward in the
    // ledger; recording it again here counted one pick twice (the reveal
    // showed "Joker Cache x2 Lv 2/2" for a single copy). Relabel that
    // entry as the starting bonus instead of adding another.
    var ledger = this.state.rewardBookHistory;
    var recorded = Array.isArray(ledger) ? ledger.slice(ledgerBefore).filter(function sameReward(entry) {
      return entry && entry.id === reward.id;
    }) : [];
    if (recorded.length) {
      recorded.forEach(function markStarter(entry) { entry.kind = "starter"; entry.round = 1; });
    } else if (Array.isArray(this.state.rewardBookHistory)) {
      this.state.rewardBookHistory.push({
        id: reward.id,
        icon: reward.icon || "\uD83C\uDF81",
        title: reward.title,
        description: reward.description || "",
        kind: "starter",
        round: 1
      });
      this.state.rewardBookHistory = this.state.rewardBookHistory.slice(-200);
    }
    saveGame(this);
    requestRender(this);
    return { ok: true, reward: reward };
  };

  var originalHydrate = proto._hydrateState;
  proto._hydrateState = function hydrateCuddleMoneyMode() {
    var result = typeof originalHydrate === "function" ? originalHydrate.apply(this, arguments) : undefined;
    ensureMode(this);
    activateGame(this);
    return result;
  };

  var originalLoad = Game.load;
  if (typeof originalLoad === "function") {
    Game.load = function loadCuddleMoneyMode() {
      var game = originalLoad.apply(this, arguments);
      if (game) activateGame(game);
      return game;
    };
  }

  var originalStartNew = proto.startNew;
  proto.startNew = function startNewCuddleMoneyMode() {
    var result = originalStartNew.apply(this, arguments);
    resetModeForNewRun(this);
    activateGame(this);
    saveGame(this);
    return typeof this.getSnapshot === "function" ? this.getSnapshot() : result;
  };

  var originalBeginRound = proto._beginRound;
  proto._beginRound = function beginRoundCuddleMoneyMode() {
    var result = originalBeginRound.apply(this, arguments);
    var mode = ensureMode(this);
    activateGame(this);
    if (!mode) return result;
    mode.roundStartingMoney = asNumber(this.state.score, 0) - asNumber(this.state.roundScore, 0);
    mode.roundStartingCash = asNumber(this.state.cuddleMoney, 0);
    if (this.isBossRound()) {
      mode.challengeOffer = null;
      mode.activeChallenge = null;
    } else {
      maybeOfferChallenge(this, mode);
      var message = String(this.state.lastMessage || "");
      if (/reach\s+-?\d+\s+total\s+points/i.test(message)) {
        this.state.lastMessage = "Solve the word to clear this stage. Every green and yellow tile scores points.";
      }
    }
    return result;
  };

  // The old target remains useful only as a twelve-round campaign length.
  // Returning zero keeps old UI/API callers harmless; the resolver below
  // bypasses the comparison entirely, including when the bank is negative.
  proto.getTarget = function getCuddleMoneyTarget() {
    return 0;
  };

  var originalResolvePendingRoundEnd = proto._resolvePendingRoundEnd;
  proto._resolvePendingRoundEnd = function resolveCuddleMoneyRoundEnd() {
    var pending = this.state && this.state.pendingRoundEnd;
    var normalSolved = Boolean(pending && pending.type === "solved" && !this.isBossRound());
    var mode = ensureMode(this);
    var result;
    if (normalSolved) {
      var hadOwnTarget = Object.prototype.hasOwnProperty.call(this, "getTarget");
      var previousTarget = this.getTarget;
      this.getTarget = function noThresholdTarget() { return Number.NEGATIVE_INFINITY; };
      try {
        result = originalResolvePendingRoundEnd.apply(this, arguments);
      } finally {
        if (hadOwnTarget) this.getTarget = previousTarget;
        else delete this.getTarget;
      }
      if (this.state.lastRoundSummary) {
        this.state.lastRoundSummary.target = null;
        this.state.lastRoundSummary.score = this.state.score;
        this.state.lastRoundSummary.roundScore = this.state.roundScore;
      }
    } else {
      result = originalResolvePendingRoundEnd.apply(this, arguments);
    }
    return result;
  };

  proto._bossGateFor = function bossGateForCuddleMoneyMode(round) {
    var value = asInteger(round, 1);
    if (value === 3 || value === 7 || value === 10) return "before-" + value;
    var roundCount = Engine.THRESHOLDS && Engine.THRESHOLDS.length ? Engine.THRESHOLDS.length : 12;
    if (value > roundCount) return "final";
    return null;
  };

  var originalApplyBossFeedback = proto._applyBossFeedback;
  proto._applyBossFeedback = function applyMiniChallengeFeedback(word, feedback) {
    var mode = ensureMode(this);
    var challenge = mode && mode.activeChallenge;
    if (!challenge || this.state.boss || asInteger(this.state.guessesUsed, 0) >= asInteger(challenge.turns, 0)) {
      return originalApplyBossFeedback.apply(this, arguments);
    }

    // Every feedback-altering challenge effect is now just the engine's own
    // effect of the same name, run against a stand-in boss: the engine picks
    // the span of tiles to touch (maskSpanFor) and applies it. This used to
    // hand three effects over and then reimplement singleLie here, blanking
    // the whole row's `learn` so the player couldn't spot the lie by which
    // letters failed to resolve. That is no longer a leak worth plugging --
    // the board marks the affected tiles up front by design -- so the lie is
    // the engine's fakeFeedback/singleLie case and the untouched tiles teach
    // the hand normally.
    if (!MASKING_EFFECTS[challenge.effect]) return originalApplyBossFeedback.apply(this, arguments);

    var savedBoss = this.state.boss;
    this.state.boss = {
      id: challenge.effect,
      title: challenge.title,
      icon: challenge.icon,
      turns: challenge.turns,
      hiddenIndex: challenge.hiddenIndex,
      hiddenIndices: challenge.hiddenIndices
    };
    try {
      return originalApplyBossFeedback.apply(this, arguments);
    } finally {
      this.state.boss = savedBoss;
    }
  };

  function challengeValidationError(game, challenge) {
    if (!challenge) return "";
    var guessIndex = asInteger(game.state.guessesUsed, 0);
    if (guessIndex >= asInteger(challenge.turns, 0)) return "";
    var word = String(typeof game.getDraftWord === "function" ? game.getDraftWord() : "").toUpperCase();
    if (word.length !== 5) return "";
    if (challenge.effect === "vowelBudget") {
      var vowelCount = word.split("").filter(function isVowel(letter) {
        return "AEIOU".indexOf(letter) >= 0;
      }).length;
      if (vowelCount > asInteger(challenge.limit, 2)) {
        return challenge.title + ": use at most " + challenge.limit + " vowels on this guess.";
      }
    }
    if (challenge.effect === "uniqueLetters" && new Set(word.split("")).size !== 5) {
      return challenge.title + ": the opening guess must use five different letters.";
    }
    return "";
  }

  // Rewards for solving the stage, not for what the solving guess itself
  // did. The cash-out shows them in the "Solving bonus" box under the rows
  // rather than piled onto the last row.
  var SOLVE_BONUS_FIELDS = [
    ["earlyBonus", "Solved early", "unused guesses"],
    ["cuddleSolveBonus", "Solve bonus", ""],
    ["mulliganBonus", "Unused mulligans", ""],
    ["challengeBonus", "Challenge cleared", ""],
    ["presetTrialBonus", "Trial passed", ""]
  ];

  function solveBonusLines(entry) {
    if (!entry) return [];
    var spare = Math.max(0, Math.round(asNumber(entry.unusedRows, 0)));
    return SOLVE_BONUS_FIELDS
      .map(function line(field) {
        var label = field[0] === "earlyBonus" && spare
          ? "Solved " + spare + " guess" + (spare === 1 ? "" : "es") + " early"
          : field[1];
        return { label: label, detail: field[2], amount: Math.round(asNumber(entry[field[0]], 0)) };
      })
      .filter(function keep(line) { return line.amount; });
  }

  // What the guess itself earned: its tiles, a quest it completed, and any
  // penalty it took.
  // What a guess paid on the spot, shown in the header as it landed:
  // its points squares and quest bonuses. Marked on the guess
  // (umtInstantShown) when it isn't the solving one, and left out of its
  // cash-out row.
  function paidOnTheSpot(entry) {
    if (!entry) return 0;
    return Math.max(0, asNumber(entry.squarePoints, 0))
      + Math.max(0, asNumber(entry.questBonus, 0))
      + Math.max(0, asNumber(entry.questFinalBonus, 0))
      + Math.max(0, asNumber(entry.cuddleQuestBonus, 0))
      + Math.max(0, asNumber(entry.coachDoubleQuestBonus, 0));
  }

  // The small "+N" rising from a header counter (cuddle-powers.js).
  function headerPop(selector, text, kind) {
    if (typeof window.CuddleHeaderPop === "function") window.CuddleHeaderPop(selector, text, kind);
  }

  function shownAlready(entry) {
    return entry ? Math.max(0, asNumber(entry.umtInstantShown, 0)) : 0;
  }

  function rowMoney(entry) {
    if (!entry) return 0;
    return asNumber(entry.scoreDelta, 0) - shownAlready(entry)
      + asNumber(entry.questBonus, 0)
      + asNumber(entry.questFinalBonus, 0)
      + asNumber(entry.cuddleQuestBonus, 0)
      + asNumber(entry.coachDoubleQuestBonus, 0)
      - asNumber(entry.questTrialPenalty, 0)
      - asNumber(entry.ratchetQuestPenalty, 0)
      - asNumber(entry.latePenalty, 0);
  }

  // Every line that fed rowMoney, labelled, so a payout row can be opened up
  // to show where its figure came from. Tile money is split by colour using
  // the rates recorded on the guess itself (entry.tileRates), since upgrades
  // move those rates mid-run.
  function rowBreakdown(entry) {
    if (!entry) return [];
    var lines = [];
    var rates = entry.tileRates || {};
    var tile = function addTile(count, rate, label) {
      // Rounded down, as the engine scores a row (Colour Surge's half points).
      var total = Math.floor(asNumber(count, 0) * asNumber(rate, 0) + 1e-9);
      if (!asNumber(count, 0) || !total) return;
      lines.push({ label: count + " " + label, detail: formatPoints(rate) + " each", amount: total });
    };
    tile(entry.greenCount, rates.green, asNumber(entry.greenCount, 0) === 1 ? "green tile" : "green tiles");
    tile(entry.yellowCount, rates.yellow, asNumber(entry.yellowCount, 0) === 1 ? "yellow tile" : "yellow tiles");
    tile(entry.greyCount, rates.grey, asNumber(entry.greyCount, 0) === 1 ? "grey tile" : "grey tiles");

    // Points squares on the board this guess hit (a yellow pays 5, a
    // green 10) are part of the row's points too.
    var squares = Math.round(asNumber(entry.squarePoints, 0));
    var shown = shownAlready(entry) > 0;
    if (squares && !shown) lines.push({ label: "Points square", detail: "a green or yellow on the square", amount: squares });

    // Anything the lines above can't account for (an older save with no
    // tileRates or squarePoints, or a bonus folded into scoreDelta by
    // another layer) still has to add up, so the remainder rides in as one
    // honest line -- most often a points square from an older save.
    var tileTotal = lines.reduce(function sum(total, line) { return total + line.amount; }, 0) + (shown ? squares : 0);
    var remainder = Math.round(asNumber(entry.scoreDelta, 0)) - tileTotal;
    if (remainder) lines.push({ label: "Other points", detail: "usually a points square", amount: remainder });

    var extra = function addExtra(amount, label, detail) {
      var value = Math.round(asNumber(amount, 0));
      if (value) lines.push({ label: label, detail: detail || "", amount: value });
    };
    if (!shown) {
      extra(entry.questBonus, "Quest complete");
      extra(entry.questFinalBonus, "Final quest bonus");
      extra(entry.cuddleQuestBonus, "Quest bonus");
      extra(entry.coachDoubleQuestBonus, "Double quest bonus");
    }
    extra(-asNumber(entry.questTrialPenalty, 0), "Quest trial missed");
    extra(-asNumber(entry.ratchetQuestPenalty, 0), "Boss burden");
    extra(-asNumber(entry.latePenalty, 0), "Too many guesses");
    return lines;
  }

  // A stage can lose points (late guesses, a broken challenge...) and take
  // them off the total, but never below zero. A solved stage is floored
  // once its last bonus is in (cuddle-rebalance-v5.js floorRunScore); a
  // lost run here.
  function floorScore(state) {
    var score = asNumber(state.score, 0);
    if (score >= 0) return;
    state.roundScore = asNumber(state.roundScore, 0) - score;
    state.score = 0;
  }

  function buildPayout(game, challenge, wasBoss) {
    var state = game.state;
    var mode = ensureMode(game);
    // From what the header showed: the stage's start, plus what it had
    // already banked mid-stage (Opening Verse; on-the-spot payouts move
    // roundStartingMoney as they land).
    var start = asNumber(mode.roundStartingMoney, asNumber(state.score, 0) - asNumber(state.roundScore, 0))
      + asNumber(state.roundOpeningPoints, 0);
    var finish = asNumber(state.score, 0);
    var rows = (Array.isArray(state.history) ? state.history : []).map(function payoutRow(entry, index) {
      return {
        index: index,
        word: String(entry && entry.word || "").toUpperCase(),
        feedback: (entry && (entry.shownFeedback || entry.feedback) || []).slice(),
        timedOut: Boolean(entry && entry.timedOut),
        washout: Boolean(entry && entry.umtWashout),
        late: Boolean(entry && asNumber(entry.latePenalty, 0) > 0),
        amount: Math.round(rowMoney(entry)),
        breakdown: rowBreakdown(entry)
      };
    });
    if (!rows.length) return null;
    var expected = Math.round(finish - start);
    var allocated = rows.reduce(function sumRows(total, row) { return total + row.amount; }, 0);
    var stageBonus = expected - allocated;
    return {
      id: [state.runId, state.round, Date.now(), Math.floor(randomFor(game) * 1000000)].join("-"),
      round: state.round,
      word: String(state.secret || "").toUpperCase(),
      wasBoss: Boolean(wasBoss),
      from: Math.round(start),
      to: Math.round(finish),
      total: expected,
      // The wallet when the stage began: the cash-out shows what the stage
      // paid in money too (payoutMoney), stage clear included.
      cashFrom: Math.round(asNumber(mode.roundStartingCash, asNumber(state.cuddleMoney, 0))),
      stageBonus: stageBonus,
      rows: rows,
      challenge: challenge ? {
        title: challenge.title,
        icon: challenge.icon,
        reward: challenge.reward
      } : null
    };
  }

  // Same check as submitDraft below, so the rule shows before sending.
  var originalCanSubmit = proto.canSubmit;
  proto.canSubmit = function canSubmitCuddleMoney() {
    var base = originalCanSubmit.apply(this, arguments);
    if (!base || base.ok === false || !this.state || this.state.status !== "playing" || this.isBossRound()) return base;
    var mode = this.state.cuddleMoneyMode;
    var error = challengeValidationError(this, mode ? mode.activeChallenge : null);
    return error ? Object.assign({}, base, { ok: false, error: error }) : base;
  };

  var originalSubmitDraft = proto.submitDraft;
  proto.submitDraft = function submitCuddleMoneyDraft() {
    activateGame(this);
    var state = this.state;
    var mode = ensureMode(this);
    var wasBoss = this.isBossRound();
    var challenge = !wasBoss && mode ? mode.activeChallenge : null;
    var restrictionError = challengeValidationError(this, challenge);
    if (restrictionError) return { ok: false, error: restrictionError };

    var cashBefore = asNumber(state.cuddleMoney, 0);
    var result = originalSubmitDraft.apply(this, arguments);
    if (!result || !result.ok) return result;
    var entry = state.history && state.history[state.history.length - 1];

    // A guess that doesn't end the stage: what it paid on the spot goes in
    // the header now (with a small "+N"), and stays out of the cash-out.
    if (!result.solved && !state.pendingRoundEnd && entry && !entry.umtInstantShown && mode) {
      var instant = paidOnTheSpot(entry);
      if (instant > 0) {
        entry.umtInstantShown = instant;
        mode.roundStartingMoney = asNumber(mode.roundStartingMoney, 0) + instant;
        headerPop(".cuddle-header-points", "+" + Math.round(instant), "points");
      }
      var cash = asNumber(state.cuddleMoney, 0) - cashBefore;
      if (cash > 0) {
        mode.roundStartingCash = asNumber(mode.roundStartingCash, 0) + cash;
        headerPop(".cuddle-header-money", "+$" + Math.round(cash), "money");
      }
    }

    if (result.solved && !wasBoss) {
      if (challenge) {
        // A mini challenge's reward is Money, not Points -- kept out of
        // state.score/roundScore entirely so it never counts toward this
        // round's points target or shows up as a per-guess row in the
        // cash-out below (see stageBonusMarkup's own note on the same
        // split).
        var reward = Math.max(0, asInteger(challenge.reward, 0));
        state.cuddleMoney = asNumber(state.cuddleMoney, 0) + reward;
        if (entry) entry.challengeBonus = reward;
        if (state.lastRoundSummary) {
          state.lastRoundSummary.challenge = challenge.title;
          state.lastRoundSummary.challengeBonus = reward;
        }
        mode.completedChallenges += 1;
        state.lastMessage = (state.lastMessage || "") + " Mini challenge cleared: " + challenge.title + " " + formatDelta(reward) + ".";
      }
      mode.pendingPayout = buildPayout(this, challenge);
      mode.activeChallenge = null;
    } else if (state.status === "lost" && challenge) {
      mode.failedChallenges += 1;
      mode.activeChallenge = null;
    }
    if (state.status === "lost") floorScore(state);

    saveGame(this);
    queueUiEnhancement();
    return result;
  };

  // A boss round never scores per guess (it's pass/fail), but quest/mulligan
  // bonuses can still land money during one, and clearing a non-final boss
  // cascades straight into _advanceRound()/_beginRound() for the very next
  // round (see cuddle-engine.js's _clearBoss) -- by the time submitDraft's
  // own wrapper would run buildPayout, state.history and
  // mode.roundStartingMoney already belong to the NEW round. So the boss
  // round's payout has to be captured here, before the composed _clearBoss
  // call does any of that.
  var originalClearBoss = proto._clearBoss;
  proto._clearBoss = function clearBossCuddleMoneyMode() {
    activateGame(this);
    var mode = ensureMode(this);
    var payout = buildPayout(this, null, true);
    if (payout) mode.pendingPayout = payout;
    var result = originalClearBoss.apply(this, arguments);
    saveGame(this);
    queueUiEnhancement();
    return result;
  };

  var originalMulligan = proto.mulligan;
  proto.mulligan = function mulliganCuddleMoneyMode() {
    activateGame(this);
    var mode = ensureMode(this);
    var challenge = mode && mode.activeChallenge;
    if (challenge && challenge.effect === "mulliganLock" && asInteger(this.state.guessesUsed, 0) < 1) {
      return { ok: false, error: challenge.title + ": submit the opening guess before using a mulligan." };
    }
    return originalMulligan.apply(this, arguments);
  };

  var originalForfeitGuess = proto.forfeitGuess;
  proto.forfeitGuess = function forfeitCuddleMoneyGuess() {
    activateGame(this);
    var result = originalForfeitGuess.apply(this, arguments);
    var mode = ensureMode(this);
    if (result && result.ok && this.state.status === "lost" && mode && mode.activeChallenge) {
      mode.failedChallenges += 1;
      mode.activeChallenge = null;
      saveGame(this);
    }
    return result;
  };

  // A stage's cash-out waiting or counting: until it's collected, the
  // header shows what it had before it (the cash-out's starting figures),
  // not the total it's about to reach.
  function heldPayout() {
    var mode = activeGame && activeGame.state ? activeGame.state[MODE_KEY] : null;
    if (payoutRunning && runningPayoutPayload) return runningPayoutPayload;
    return mode && mode.pendingPayout && mode.pendingPayout.id !== mode.lastAnimatedPayoutId ? mode.pendingPayout : null;
  }

  function replaceVisibleMoneyCopy(root, game) {
    /* UMT_CUDDLE_STABILITY_V2_MONEY_COPY */
    var state = game && game.state ? game.state : {};
    var score = Number(state.score || 0);
    var roundIsLive = state.status === "playing" && !state.pendingRoundEnd;
    var provisional = roundIsLive ? Number(state.roundScore || 0) : 0;
    // Points: this run's ordinary score. Money (below) is the separate,
    // always-spendable currency the shop and events actually charge --
    // see cuddle-points-money.js.
    // Same figure as the header's "Next boss" line (engine's bankedScore),
    // so a stage-start grant like Opening Verse shows in both at once.
    var visiblePoints = game && typeof game.bankedScore === "function"
      ? Math.round(game.bankedScore())
      : Math.max(0, Math.round(roundIsLive ? score - provisional : score));
    var held = heldPayout();
    if (held && Number.isFinite(Number(held.from))) visiblePoints = Math.max(0, Math.round(Number(held.from)));
    var pointsText = visiblePoints.toLocaleString();
    // Like the points, the money waits for the cash-out: what the solve
    // paid shows there, then here.
    var money = Math.max(0, Math.round(held && Number.isFinite(Number(held.cashFrom)) ? Number(held.cashFrom) : Number(state.cuddleMoney || 0)));
    var moneyText = formatMoney(money);
    // Golden Ledger: the points the money counts as, small beside the
    // points (not the money).
    var ledgerRate = 0;
    try { ledgerRate = Number(window.CuddleNewBadges && window.CuddleNewBadges.ledgerRate(game)) || 0; } catch (_error) { ledgerRate = 0; }
    var ledgerPoints = ledgerRate > 0 ? Math.floor(money * ledgerRate) : 0;
    var ledgerText = ledgerRate > 0 ? "(+" + ledgerPoints.toLocaleString() + ")" : "";
    var pointsLabel = visiblePoints + " points" + (ledgerRate > 0 ? ", plus " + ledgerPoints + " from your money" : "");
    root.querySelectorAll(".cuddle-header-score").forEach(function updateHeader(element) {
      // The play screen's points carry the next boss's target beside them
      // (cuddle-ui.js): only the number itself is rewritten.
      var value = element.querySelector(".cuddle-header-points-value");
      var credit = element.querySelector(".umt-ledger-credit");
      if (!value && ledgerText) {
        // A bare number: wrap it so the credit can sit beside it.
        value = document.createElement("span");
        value.className = "cuddle-header-points-value";
        element.textContent = "";
        element.appendChild(value);
        credit = null;
      }
      value = value || element;
      if (value.textContent !== pointsText) value.textContent = pointsText;
      if (ledgerText) {
        if (!credit) {
          credit = document.createElement("small");
          credit.className = "umt-ledger-credit";
          credit.title = "Golden Ledger: your money adds this many points toward a boss's target";
          value.insertAdjacentElement("afterend", credit);
        }
        if (credit.textContent !== ledgerText) credit.textContent = ledgerText;
      } else if (credit) {
        credit.remove();
      }
      if (element.getAttribute("aria-label") !== pointsLabel) element.setAttribute("aria-label", pointsLabel);
    });
    root.querySelectorAll(".cuddle-header-money").forEach(function updateHeaderMoney(element) {
      if (element.textContent !== moneyText) element.textContent = moneyText;
      if (element.getAttribute("aria-label") !== money + " money") element.setAttribute("aria-label", money + " money");
    });
    var stats = root.querySelector(".cuddle-round-intro-stats");
    if (stats) {
      var blocks = stats.children;
      if (blocks[0]) {
        var label = blocks[0].querySelector("span");
        var value = blocks[0].querySelector("strong");
        if (label && label.textContent !== "Current points") label.textContent = "Current points";
        if (value && value.textContent !== pointsText) value.textContent = pointsText;
      }
      for (var index = 1; index < blocks.length; index += 1) blocks[index].hidden = true;
    }
    var shopWalletValue = root.querySelector(".cuddle-shop-wallet strong");
    if (shopWalletValue) {
      // The shop spends Money, not Points.
      if (shopWalletValue.textContent !== moneyText) shopWalletValue.textContent = moneyText;
    }
    root.querySelectorAll(".cuddle-shop-item-cost").forEach(function updateShopCost(element) {
      var current = element.textContent.trim();
      var matched = current.match(/\d[\d,]*/);
      if (!matched) return;
      var next = /^Need/i.test(current) ? "Need $" + matched[0]
        : (/^Sold/i.test(current) ? current : "$" + matched[0]);
      if (next !== current) element.textContent = next;
    });
  }

  function removeElement(id) {
    var element = document.getElementById(id);
    if (element) element.remove();
  }

  function starterRewardModal(game, mode) {
    if (!mode.starterRewardPending || !mode.starterRewardChoices.length) {
      removeElement("cuddleMoneyStarterOverlay");
      return;
    }
    var root = document.getElementById("cuddleRoot");
    if (!root || !root.querySelector(".cuddle-header")) return;
    if (document.getElementById("cuddleMoneyStarterOverlay")) return;
    var cards = mode.starterRewardChoices.map(function rewardCard(reward) {
      var tier = /^(common|rare|epic|legendary)$/.test(String(reward.starterTier || "")) ? reward.starterTier : "";
      return "<button type=\"button\" class=\"cuddle-money-choice" + (tier ? " cuddle-v8-rarity cuddle-v8-" + tier : "") + "\" data-cuddle-money-action=\"starter\" data-reward-id=\"" + escapeHtml(reward.id) + "\">"
        + "<span class=\"cuddle-money-choice-icon\">" + escapeHtml(reward.icon || "\uD83C\uDF81") + "</span>"
        + "<span><strong>" + escapeHtml(reward.title) + "</strong><small>" + goldenMoney(escapeHtml(reward.description)) + "</small></span>"
        // Last, so the text keeps its place as the card's second child
        // (cuddle-money-mode.css); it is pinned to the corner anyway.
        + (tier ? "<span class=\"cuddle-v8-rarity-badge\" role=\"img\" aria-label=\"" + tier + " rarity\">" + tier + "</span>" : "")
        + "</button>";
    }).join("");
    root.insertAdjacentHTML("beforeend",
      "<div id=\"cuddleMoneyStarterOverlay\" class=\"cuddle-money-overlay\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"cuddleMoneyStarterTitle\">"
      + "<section class=\"cuddle-money-modal\"><span class=\"cuddle-money-kicker\">STARTING BONUS</span>"
      + "<h2 id=\"cuddleMoneyStarterTitle\">Choose your Starting Bonus!</h2>"
      + "<p>Choose one permanent bonus before your first Cuddle.</p>"
      + "<div class=\"cuddle-money-choice-grid\">" + cards + "</div></section></div>"
    );
  }

  function challengeOfferModal(game, mode) {
    if (!mode.challengeOffer || mode.starterRewardPending) {
      removeElement("cuddleMoneyChallengeOverlay");
      return;
    }
    var root = document.getElementById("cuddleRoot");
    if (!root || !root.querySelector(".cuddle-header")) return;
    var existing = document.getElementById("cuddleMoneyChallengeOverlay");
    if (existing) return;
    var challenge = mode.challengeOffer;
    root.insertAdjacentHTML("beforeend",
      "<div id=\"cuddleMoneyChallengeOverlay\" class=\"cuddle-money-overlay\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"cuddleMoneyChallengeTitle\">"
      + "<section class=\"cuddle-money-modal cuddle-money-challenge-offer\">"
      + "<span class=\"cuddle-money-kicker\">OPTIONAL MINI BOSS</span>"
      + "<div class=\"cuddle-money-offer-icon\">" + escapeHtml(challenge.icon) + "</div>"
      + "<h2 id=\"cuddleMoneyChallengeTitle\">" + escapeHtml(challenge.title) + "</h2>"
      + "<p>" + escapeHtml(challenge.description) + "</p>"
      + "<div class=\"cuddle-money-reward-chip\">Solve it: " + formatDelta(challenge.reward) + "</div>"
      + "<div class=\"cuddle-money-modal-actions\">"
      + "<button type=\"button\" class=\"cuddle-btn\" data-cuddle-money-action=\"decline-challenge\">No thanks</button>"
      + "<button type=\"button\" class=\"cuddle-btn cuddle-btn-primary\" data-cuddle-money-action=\"accept-challenge\">Accept challenge</button>"
      + "</div></section></div>"
    );
  }

  // Pure markup, no DOM writes -- rendered declaratively as part of the
  // normal Cuddle play-screen template now (see cuddle-campaign.js's
  // insertMap, which splices this into the top of .cuddle-left-column,
  // same place as the boss/quest cards). It used to be patched into the
  // DOM after the fact via insertAdjacentHTML on every render tick, which
  // meant the base engine's full innerHTML re-render (on every guess) wiped
  // it out and this recreated it from scratch each time -- replaying the
  // entrance animation and briefly bumping the header's own height on
  // every single guess, which is what made it feel like the page kept
  // jumping back to the top. Keeping the same ids/classes so
  // syncChallengeClock's getElementById lookups keep working unchanged.
  function activeChallengeBannerMarkup(game, mode) {
    var challenge = mode.activeChallenge;
    if (!challenge || game.isBossRound()) return "";
    return (
      "<section id=\"cuddleMoneyChallengeBanner\" class=\"cuddle-money-challenge-banner\" aria-live=\"polite\">"
      + "<span class=\"cuddle-money-challenge-copy\"><strong>" + escapeHtml(challenge.title || "") + "</strong><em>" + escapeHtml(challenge.description || "") + "</em></span>"
      + "<span id=\"cuddleMoneyClock\" class=\"cuddle-money-clock\" hidden></span>"
      + "</section>"
    );
  }

  function tileMarkup(letter, result) {
    var safeResult = ["green", "yellow", "grey", "blue", "unknown", "late"].indexOf(result) >= 0 ? result : "";
    return "<span class=\"cuddle-money-payout-tile" + (safeResult ? " is-" + safeResult : "") + "\">" + escapeHtml(letter || "") + "</span>";
  }

  function breakdownMarkup(row) {
    var lines = (Array.isArray(row.breakdown) ? row.breakdown : []).slice();
    // Several layers adjust a row's figure after its lines were built (the
    // unused-row rebuild in cuddle-coach-expansion.js, reconcilePendingPayout
    // in cuddle-rebalance-v5.js). Rather than chase each one, the remainder
    // is reconciled here so the lines always sum to the figure on the row.
    var listed = lines.reduce(function sum(total, line) { return total + Math.round(asNumber(line.amount, 0)); }, 0);
    var remainder = Math.round(asNumber(row.amount, 0)) - listed;
    if (remainder) lines.push({ label: lines.length ? "Round bonus" : "Round total", amount: remainder });
    if (!lines.length) return "<p class=\"cuddle-money-row-detail-empty\">" + (row.washout ? "Washed out the hand: no points." : "This guess paid nothing.") + "</p>";
    return "<dl class=\"cuddle-money-row-detail-list\">" + lines.map(function detailLine(line) {
      var amount = Math.round(asNumber(line.amount, 0));
      return "<div class=\"cuddle-money-row-detail-line" + (amount < 0 ? " is-negative" : "") + "\">"
        + "<dt>" + escapeHtml(line.label || "")
        + (line.detail ? "<small>" + escapeHtml(line.detail) + "</small>" : "")
        + "</dt><dd>" + formatPointsDelta(amount) + "</dd></div>";
    }).join("") + "</dl>";
  }

  function payoutRowMarkup(row) {
    var word = row.washout ? "WASH!" : row.timedOut ? "TIME!" : (row.word || "     ").padEnd(5, " ").slice(0, 5);
    // A guess past the limit shows red: it only cost points.
    var tiles = word.split("").map(function payoutTile(letter, index) {
      return tileMarkup(letter === " " ? "" : letter, row.late ? "late" : (row.feedback[index] || ""));
    }).join("");
    var label = row.bonusRow ? "the unused guesses" : row.washout ? "washed-out guess" : row.timedOut ? "timed-out guess" : "guess " + (asNumber(row.index, 0) + 1);
    // The row's main line is a button so the breakdown is reachable by
    // keyboard and reads as tappable; the delegated handler does the toggle.
    // Its total is red only when the row lost points overall: a late guess
    // whose quest or tiles paid more than the penalty totals green.
    var lost = asNumber(row.amount, 0) < 0;
    return "<div class=\"cuddle-money-payout-row" + (row.late ? " is-late" : "") + (lost ? " is-loss" : "") + "\" data-payout-row=\"" + row.index + "\">"
      + "<button type=\"button\" class=\"cuddle-money-payout-row-main\""
      + " data-cuddle-money-action=\"toggle-payout-row\""
      + " aria-expanded=\"false\" aria-label=\"Show what " + escapeHtml(label) + " paid\">"
      + "<span class=\"cuddle-money-payout-tiles\">" + tiles + "</span>"
      + "<span class=\"cuddle-money-row-increment\">"
      // "4 × 10 =": how many spare guesses, at how much each (a bare
      // "4 × +40" read as 160).
      + (row.bonusCount > 1 ? "<small class=\"cuddle-money-row-times\">" + escapeHtml(row.bonusCount) + " × " + escapeHtml(Math.round(asNumber(row.amount, 0) / row.bonusCount)) + " =</small>" : "")
      + formatPointsDelta(row.amount) + "</span>"
      + "<span class=\"cuddle-money-row-chevron\" aria-hidden=\"true\"></span>"
      + "</button>"
      + "<div class=\"cuddle-money-row-detail\" hidden>" + breakdownMarkup(row) + "</div>"
      + "</div>";
  }

  function animateBank(element, from, to, duration) {
    return new Promise(function animatePromise(resolve) {
      if (!element || duration <= 0) {
        if (element) element.textContent = formatPoints(to);
        resolve();
        return;
      }
      var startTime = performance.now();
      function frame(now) {
        var progress = clamp((now - startTime) / duration, 0, 1);
        var eased = 1 - Math.pow(1 - progress, 3);
        element.textContent = formatPoints(Math.round(from + (to - from) * eased));
        if (progress < 1) requestAnimationFrame(frame);
        else resolve();
      }
      requestAnimationFrame(frame);
    });
  }

  function delay(milliseconds) {
    return new Promise(function delayPromise(resolve) { setTimeout(resolve, milliseconds); });
  }

  async function runPayoutAnimation(payload, overlay) {
    var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var instant = Boolean(payload.replayInstantly);
    var rows = Array.from(overlay.querySelectorAll(".cuddle-money-payout-row"));
    // One row's beat: the count, then a short pause, in the same proportion
    // as the base timings.
    var rowMs = Math.max(CONFIG.payoutRowMinMs, Math.min(CONFIG.payoutRowMaxMs, CONFIG.payoutRowsTotalMs / Math.max(1, rows.length)));
    var share = CONFIG.payoutBankDurationMs / (CONFIG.payoutBankDurationMs + CONFIG.payoutRowPauseMs);
    var rowPause = instant ? 0 : reduceMotion ? 20 : Math.round(rowMs * (1 - share));
    var rowCount = Math.round(rowMs * share);
    var bankDuration = instant || reduceMotion ? 0 : rowCount;
    // The total's count-up keeps its own length.
    var sumDuration = instant || reduceMotion ? 0 : CONFIG.payoutBankDurationMs;
    // cuddleMoneyRowRing follows the row's count.
    overlay.style.setProperty("--payout-row-ms", rowCount + "ms");
    var bank = overlay.querySelector("#cuddleMoneyBankCounter");
    var current = payload.from;
    // A redraw mid-count rebuilds the overlay and starts a new run of this
    // function; it picks up at the first row the old one hadn't settled,
    // and the old one (still holding the detached overlay) stops.
    var token = (payload.animationToken || 0) + 1;
    payload.animationToken = token;
    var startAt = instant ? 0 : Math.min(rows.length, Math.max(0, payload.settledRows || 0));
    for (var settled = 0; settled < startAt; settled += 1) {
      rows[settled].classList.add("is-settled");
      var shown = rows[settled].querySelector(".cuddle-money-row-increment");
      if (shown) shown.classList.add("is-visible");
      current += payload.rows[settled].amount;
    }
    if (bank) bank.textContent = formatPoints(current);
    for (var index = startAt; index < rows.length; index += 1) {
      var rowElement = rows[index];
      var row = payload.rows[index];
      rowElement.classList.add("is-counting");
      var increment = rowElement.querySelector(".cuddle-money-row-increment");
      if (increment) increment.classList.add("is-visible");
      await animateBank(bank, current, current + row.amount, bankDuration);
      if (payload.animationToken !== token) return;
      current += row.amount;
      rowElement.classList.remove("is-counting");
      rowElement.classList.add("is-settled");
      payload.settledRows = index + 1;
      await delay(rowPause);
      if (payload.animationToken !== token) return;
    }
    // Every row paid: the solving bonus lights up (green, with the sum's
    // chime, cuddle-audio.js) and the points count up to the full total.
    var bonus = overlay.querySelector(".umt-stage-bonus-section");
    var firstTime = !payload.bonusShown;
    payload.bonusShown = true;
    if (bonus) {
      bonus.classList.remove("is-pending");
      if (firstTime && !instant && !reduceMotion) {
        bonus.classList.add("is-revealing");
        if (typeof bonus.scrollIntoView === "function") bonus.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    }
    if (firstTime) overlay.classList.add("is-summing");
    if (bank && firstTime && current !== payload.to && sumDuration > 0) {
      bank.classList.add("is-summing");
      await animateBank(bank, current, payload.to, sumDuration);
      if (payload.animationToken !== token) return;
    }
    if (bank) bank.textContent = formatPoints(payload.to);
    var total = overlay.querySelector(".cuddle-money-payout-total");
    var collect = overlay.querySelector("[data-cuddle-money-action=\"collect-payout\"]");
    if (total) total.classList.add("is-visible");
    refreshPayoutMoney(payload, overlay);
    overlay.querySelectorAll(".cuddle-money-payout-total.is-money").forEach(function show(row) { row.classList.add("is-visible"); });
    overlay.classList.add("is-finished");
    if (collect) {
      collect.hidden = false;
      collect.focus({ preventScroll: true });
    }
  }

  // Everything a stage paid that never rode on one specific guess (unused
  // mulligans, unused Jokers, Reserve Dividend, a mini challenge clear,
  // Rainy Day interest...), itemized -- cuddle-rebalance-v5.js keeps its
  // own lastPayoutLines trimmed to the current round, and deliberately
  // keeps these amounts off the per-guess rows so each one is reported
  // here and only here. Falls back to one lump figure (payload.stageBonus,
  // the round's total minus what the per-guess rows account for) only for
  // a reward source that predates lastPayoutLines.
  // Everything the stage paid for being solved, below the rows: the solve
  // rewards recorded on the guesses (solved early / within the window,
  // unused mulligans...), then the stage-level extras the rebalance layer
  // itemizes (challenge cleared, combos...), then anything left over.
  function payoutMoney(payload) {
    var state = activeGame && activeGame.state;
    // The stage-clear payment lands later, when the stage is left
    // (cuddle-points-money.js), so it's added here.
    var clear = Math.max(0, asNumber(window.CuddleStageClearMoney, 0));
    if (!state || payload.cashFrom == null) return clear;
    return Math.max(0, Math.round(asNumber(state.cuddleMoney, 0) - asNumber(payload.cashFrom, 0))) + clear;
  }

  // Both amounts, always: the points and the money this stage pays.
  function collectLabel(payload) {
    return "Collect <b class=\"cuddle-money-collect-pts\">" + formatPointsDelta(payload.total) + " pts</b>"
      + " <b class=\"cuddle-money-collect-cash\">+" + formatMoney(payoutMoney(payload)) + "</b>";
  }

  // The money row and the Collect label read the wallet when they're
  // shown, so money paid as the stage resolves (the stage clear) counts.
  function refreshPayoutMoney(payload, overlay) {
    var money = payoutMoney(payload);
    var row = overlay.querySelector(".cuddle-money-payout-total.is-money");
    if (row) {
      row.hidden = !money;
      var value = row.querySelector("strong");
      if (value) value.textContent = "+" + formatMoney(money);
    }
    var collect = overlay.querySelector("[data-cuddle-money-action=\"collect-payout\"]");
    if (collect) collect.innerHTML = collectLabel(payload);
  }

  function stageBonusMarkup(game, payload) {
    var custom = game && game.state && game.state.cuddleRebalanceV5;
    var history = game && game.state && Array.isArray(game.state.history) ? game.state.history : [];
    var solveLines = [];
    history.forEach(function collect(entry) {
      solveBonusLines(entry).forEach(function merge(line) {
        var existing = solveLines.find(function same(item) { return item.label === line.label; });
        if (existing) existing.amount += line.amount;
        else solveLines.push({ label: line.label, amount: line.amount });
      });
    });
    var stageLines = Array.isArray(custom && custom.lastPayoutLines)
      ? custom.lastPayoutLines
          .map(function normalize(line) {
            return { label: String(line && line.label || ""), amount: Math.round(asNumber(line && line.amount, 0)), money: Math.round(asNumber(line && line.money, 0)) };
          })
          .filter(function keep(line) { return line.label && (line.amount || line.money); })
      : [];
    var lines = solveLines.concat(stageLines);
    var listed = lines.reduce(function sum(total, line) { return total + line.amount; }, 0);
    var remainder = Math.round(asNumber(payload.stageBonus, 0)) - listed;
    if (remainder && !stageLines.length) lines.push({ label: "Other stage rewards", amount: remainder });
    if (!lines.length) return "";
    // Dimmed while the rows count; it lights up once they're all paid
    // (runPayoutAnimation).
    return "<div class=\"umt-stage-bonus-section" + (payload.bonusShown ? "" : " is-pending") + "\">"
      + "<div class=\"umt-stage-bonus-title\">Solving bonus</div>"
      + lines.map(function row(line) {
          return "<div class=\"umt-stage-bonus-line\"><span>" + escapeHtml(line.label) + "</span>"
            + (line.money ? "<em class=\"umt-stage-bonus-money\">+$" + line.money + "</em>" : "")
            + (line.amount || !line.money ? "<strong>" + formatPointsDelta(line.amount) + "</strong>" : "") + "</div>";
        }).join("")
      + "</div>";
  }

  // The word just solved, as a row of green tiles at the top of the
  // cash-out (it used to sit on the upgrade screen that follows).
  function payoutWordMarkup(payload) {
    var word = String(payload && payload.word || "");
    if (!/^[A-Z]{5}$/.test(word)) return "";
    return "<div class=\"cuddle-money-payout-word\" aria-label=\"Solved: " + escapeHtml(word) + "\">"
      + word.split("").map(function wordTile(letter) {
          return "<span>" + escapeHtml(letter) + "</span>";
        }).join("")
      + "</div>";
  }

  function startPendingPayout(game, mode) {
    if (payoutRunning || !mode.pendingPayout) return;
    // A word just found is still being celebrated (cuddle-solve-fx.js):
    // the cash-out follows it.
    if (window.CuddleSolveFx && window.CuddleSolveFx.busy()) {
      setTimeout(queueUiEnhancement, 150);
      return;
    }
    var root = document.getElementById("cuddleRoot");
    if (!root || !root.querySelector(".cuddle-header")) return;
    var payload = mode.pendingPayout;
    if (!payload || payload.id === mode.lastAnimatedPayoutId) {
      mode.pendingPayout = null;
      return;
    }
    payoutRunning = true;
    runningPayoutPayload = payload;
    mode.pendingPayout = null;
    mode.lastAnimatedPayoutId = payload.id;
    saveGame(game);

    var confetti = "";
    for (var index = 0; index < CONFIG.payoutCoinCount; index += 1) {
      confetti += "<i style=\"--coin-x:" + (5 + (index * 37) % 90) + "%;--coin-delay:" + ((index % 8) * 0.08) + "s;--coin-spin:" + (index % 2 ? 1 : -1) + "\"></i>";
    }
    var challengeLine = payload.challenge
      ? "<p class=\"cuddle-money-payout-challenge\">" + escapeHtml(payload.challenge.icon) + " " + escapeHtml(payload.challenge.title) + " cleared: " + formatDelta(payload.challenge.reward) + "</p>"
      : "";
    root.insertAdjacentHTML("beforeend",
      "<div id=\"cuddleMoneyPayoutOverlay\" class=\"cuddle-money-overlay cuddle-money-payout-overlay\" role=\"dialog\" aria-modal=\"true\" aria-labelledby=\"cuddleMoneyPayoutTitle\">"
      + "<div class=\"cuddle-money-confetti\" aria-hidden=\"true\">" + confetti + "</div>"
      + "<section class=\"cuddle-money-payout-card\">"
      + "<span class=\"cuddle-money-kicker\" id=\"cuddleMoneyPayoutTitle\">" + (payload.wasBoss ? "BOSS DEFEATED &middot; CASH OUT" : "ROUND " + escapeHtml(payload.round) + " CASH OUT") + "</span>"
      + payoutWordMarkup(payload)
      + challengeLine
      + "<div class=\"cuddle-money-bank\"><span>Points</span><strong id=\"cuddleMoneyBankCounter\">" + formatPoints(payload.from) + "</strong></div>"
      + "<div class=\"cuddle-money-payout-rows\">" + payload.rows.map(payoutRowMarkup).join("") + "</div>"
      + stageBonusMarkup(game, payload)
      + "<p class=\"cuddle-money-payout-hint\">Tap a row to see what it paid.</p>"
      // No total rows: the Collect button carries the points and money.
      + "</section>"
      // Collect sits in a bar pinned to the bottom of the screen, so it's
      // always in reach; the card scrolls behind it.
      + "<div class=\"cuddle-money-collect-bar\">"
      + "<button type=\"button\" class=\"cuddle-btn cuddle-btn-primary cuddle-money-collect\" data-cuddle-money-action=\"collect-payout\" hidden>" + collectLabel(payload) + "</button>"
      + "</div></div>"
    );
    var overlay = document.getElementById("cuddleMoneyPayoutOverlay");
    if (overlay) runPayoutAnimation(payload, overlay).catch(function payoutError(error) {
      console.error("Cuddle Money Mode: payout animation failed.", error);
      var collect = overlay.querySelector("[data-cuddle-money-action=\"collect-payout\"]");
      if (collect) collect.hidden = false;
    });
  }

  function clearChallengeClock() {
    if (clockHandle) clearInterval(clockHandle);
    clockHandle = null;
    clockKey = "";
    clockDeadline = 0;
    var clock = document.getElementById("cuddleMoneyClock");
    if (clock) clock.hidden = true;
  }

  function syncChallengeClock(game, mode) {
    var state = game.state;
    var challenge = mode.activeChallenge;
    var running = Boolean(
      challenge
      && challenge.effect === "clock"
      && state.status === "playing"
      && !state.roundIntroPending
      && !state.pendingRoundEnd
      && asInteger(state.guessesUsed, 0) < asInteger(challenge.turns, 0)
      && !game.isBossRound()
    );
    if (!running) {
      clearChallengeClock();
      return;
    }
    var key = [state.runId, state.round, state.guessesUsed].join(":");
    var seconds = Math.max(10, asInteger(challenge.seconds, 50));
    if (clockKey !== key) {
      clearChallengeClock();
      clockKey = key;
      clockDeadline = Date.now() + seconds * 1000;
    }
    var clock = document.getElementById("cuddleMoneyClock");
    if (clock) clock.hidden = false;

    function tick() {
      var remaining = Math.max(0, clockDeadline - Date.now());
      var display = document.getElementById("cuddleMoneyClock");
      if (display) {
        display.hidden = false;
        display.textContent = (remaining / 1000).toFixed(1) + "s";
        display.style.setProperty("--clock-progress", String(remaining / (seconds * 1000)));
      }
      if (remaining > 0) return;
      clearChallengeClock();
      var result = game.forfeitGuess();
      if (result && result.ok) {
        saveGame(game);
        requestRender(game);
      }
    }

    if (!clockHandle) clockHandle = setInterval(tick, 100);
    tick();
  }

  function enhanceUi() {
    uiQueued = false;
    var root = document.getElementById("cuddleRoot");
    if (!root || !activeGame || !activeGame.state) return;
    var mode = ensureMode(activeGame);
    // The campaign can re-render the whole Cuddle root when an asynchronous
    // category hint arrives. If that happens during cash-out, put the
    // overlay back instead of leaving later payouts permanently blocked.
    if (payoutRunning && !document.getElementById("cuddleMoneyPayoutOverlay")) {
      payoutRunning = false;
      if (runningPayoutPayload) {
        // Rows already counted come back settled and the count carries on
        // from the next one (runPayoutAnimation reads payload.settledRows),
        // so a redraw never skips the cash-out or makes it start over.
        mode.pendingPayout = runningPayoutPayload;
        mode.lastAnimatedPayoutId = null;
      }
      runningPayoutPayload = null;
    }
    replaceVisibleMoneyCopy(root, activeGame);
    starterRewardModal(activeGame, mode);
    challengeOfferModal(activeGame, mode);
    startPendingPayout(activeGame, mode);
    syncChallengeClock(activeGame, mode);
  }

  function queueUiEnhancement() {
    if (uiQueued) return;
    uiQueued = true;
    requestAnimationFrame(enhanceUi);
  }

  function installUiObserver() {
    var root = document.getElementById("cuddleRoot");
    if (!root || uiObserver) {
      queueUiEnhancement();
      return;
    }
    uiObserver = new MutationObserver(queueUiEnhancement);
    uiObserver.observe(root, { childList: true, subtree: true });
    queueUiEnhancement();
  }

  document.addEventListener("click", function handleMoneyModeClick(event) {
    var button = event.target.closest("[data-cuddle-money-action]");
    if (!button || !activeGame) return;
    event.preventDefault();
    event.stopPropagation();
    var action = button.dataset.cuddleMoneyAction;
    if (action === "toggle-payout-row") {
      var payoutRow = button.closest(".cuddle-money-payout-row");
      var detail = payoutRow && payoutRow.querySelector(".cuddle-money-row-detail");
      if (!detail) return;
      var opening = detail.hidden;
      detail.hidden = !opening;
      payoutRow.classList.toggle("is-open", opening);
      button.setAttribute("aria-expanded", opening ? "true" : "false");
      return;
    }
    if (action === "starter") {
      activeGame.chooseCuddleStarterReward(button.dataset.rewardId);
    } else if (action === "accept-challenge") {
      acceptChallenge(activeGame);
    } else if (action === "decline-challenge") {
      declineChallenge(activeGame);
    } else if (action === "collect-payout") {
      removeElement("cuddleMoneyPayoutOverlay");
      payoutRunning = false;
      runningPayoutPayload = null;
      requestRender(activeGame);
    }
  }, true);

  window.addEventListener("cuddle:campaign-update", queueUiEnhancement);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", installUiObserver);
  else installUiObserver();

  window.CuddleMoneyMode = Object.freeze({
    version: MODE_VERSION,
    config: Object.assign({}, CONFIG, {
      challengeChance: Object.assign({}, CONFIG.challengeChance),
      difficultyRewardBonus: Object.assign({}, CONFIG.difficultyRewardBonus)
    }),
    challenges: CHALLENGES.map(function cloneChallenge(challenge) { return Object.assign({}, challenge); }),
    getActiveGame: function getActiveGame() { return activeGame; },
    // True from the moment a cash-out starts until Collect is pressed --
    // including the frame or two a full re-render spends replaying it, when
    // the overlay is briefly absent from the page.
    payoutActive: function payoutActive() { return payoutRunning; },
    // The points the header holds at while a cash-out is waiting or
    // counting (its starting figure), or null.
    heldPoints: function heldPoints(game) {
      var held = heldPayout();
      return held && (!game || game === activeGame) && Number.isFinite(Number(held.from)) ? Number(held.from) : null;
    },
    // The labelled lines behind one guess's payout figure. Shared so any
    // layer that rebuilds pendingPayout.rows (cuddle-coach-expansion.js does,
    // to add its unused-row bonus rows) can keep the tap-to-open breakdown
    // working instead of leaving rows the cash-out screen can't explain.
    rowBreakdown: function payoutRowBreakdown(entry) { return rowBreakdown(entry); },
    rowMoney: function payoutRowMoney(entry) { return rowMoney(entry); },
    acceptChallenge: function acceptCurrentChallenge() { return activeGame ? acceptChallenge(activeGame) : { ok: false }; },
    declineChallenge: function declineCurrentChallenge() { return activeGame ? declineChallenge(activeGame) : { ok: false }; },
    // Called from cuddle-campaign.js's insertMap while stitching together
    // the live play screen -- see activeChallengeBannerMarkup's comment for
    // why this replaced the old post-render DOM patch.
    renderChallengeBanner: function renderChallengeBanner(game) {
      if (!game || !game.state) return "";
      return activeChallengeBannerMarkup(game, ensureMode(game));
    }
  });
}());
