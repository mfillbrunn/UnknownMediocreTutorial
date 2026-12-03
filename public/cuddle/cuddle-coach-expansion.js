/* CUDDLE_COACH_EXPANSION v1
 * Optional answer counter, stackable exact-position hints, boss kits,
 * Cuddle Meter, unused-row money, and three new permanent boss rewards.
 * Loaded after cuddle-money-mode.js.
 */
(function installCuddleCoachExpansion() {
  "use strict";

  var Engine = window.CuddleEngine;
  if (!Engine || !Engine.CuddleGame) {
    console.error("Cuddle Coach Expansion: CuddleEngine was not available.");
    return;
  }

  var Game = Engine.CuddleGame;
  var proto = Game.prototype;
  if (proto.__cuddleCoachExpansionInstalled) return;
  Object.defineProperty(proto, "__cuddleCoachExpansionInstalled", {
    value: true,
    enumerable: false,
    configurable: false,
    writable: false
  });

  var VERSION = 1;
  var STATE_KEY = "cuddleCoachExpansion";
  var BASE_METER_THRESHOLD = 10;
  var MIN_METER_THRESHOLD = 3;
  // Softer Cuddle Meter, by level: how many tiles sooner the meter fills
  // (Hard's 12 goes 10, 8, then 5).
  var METER_REDUCTION = [0, 3, 5, 7];
  // What a full meter gives at each Bigger Cuddle level. They add up: each
  // level keeps everything before it and adds one more thing.
  var METER_REWARD_NAMES = ["Free mulligan", "Mulligan + consonant test", "Mulligan + consonant test + Joker", "Mulligan + consonant test + Joker + yellow hint"];
  var METER_REWARD_TOP = METER_REWARD_NAMES.length - 1;
  var ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
  var VOWELS = new Set("AEIOU".split(""));
  var HINT_UPGRADE_IDS = new Set(["coachHint", "coachEarlierHint"]);
  var activeGame = null;
  var observer = null;
  var uiQueued = false;

  // Free hints (Guesser Hint / Earlier Hints, and the forced round-3 offer
  // below) are Easy's whole reason to exist -- see trainingWheelsFor in
  // cuddle-rebalance-v5.js, which ramps down the same way for the same
  // reason. Medium/Hard chose the harder start on purpose.
  function isEasyDifficulty(game) {
    var difficulty = String(game && game.state && game.state.megaState && game.state.megaState.difficulty || "");
    return difficulty === "easy";
  }

  var UPGRADE_DEFINITIONS = Object.freeze([
    {
      id: "coachPossibleAnswers",
      key: "coachPossibleAnswers",
      icon: "🎧",
      title: "Secrets Counter",
      description: "Always see how many possible answers are left, next to the theme.",
      max: 1
    },
    {
      id: "coachMeterThreshold",
      key: "coachMeterThreshold",
      icon: "🩶",
      title: "Softer Cuddle Meter",
      description: "The Cuddle Meter fills up 2 tiles sooner. Level 2: 4 tiles sooner. Level 3: 6 tiles sooner.",
      max: 3
    },
    {
      id: "coachMeterReward",
      key: "coachMeterReward",
      icon: "🫶",
      title: "Bigger Cuddle",
      description: "Adds to what a full Cuddle Meter gives. It always gives a free mulligan; each level adds one more: a consonant tested, then a Joker card, then a yellow hint (once a stage; the last level is an Epic pick).",
      max: 3
    }
  ]);

  var SHOP_ITEMS = Object.freeze([
    {
      id: "coachBossTenLetterCull",
      icon: "✂️",
      title: "Five-Letter Cull",
      description: "NEXT BOSS: remove five letters that are not in the answer from the usable pool.",
      cost: 24,
      kind: "consumable",
      inventoryKey: "tenLetterCull"
    },
    {
      id: "coachBossUnlimitedMulligans",
      icon: "♾️",
      title: "Regular Cuddle Hands",
      description: "NEXT BOSS: use unlimited mulligans, including against no-mulligan effects.",
      cost: 28,
      kind: "consumable",
      inventoryKey: "unlimitedMulligans"
    },
    {
      id: "coachShopPossibleAnswers",
      icon: "🎧",
      title: "Permanent Secrets Counter",
      description: "PERMANENT: unlock the Secrets Remaining counter for this run.",
      cost: 44,
      kind: "permanent",
      upgradeId: "coachPossibleAnswers"
    }
  ]);

  // Boss rewards this layer owns the effects of. (Golden Compass is
  // retired; Clear Sight is now Yellow Guesser Hint's second stage, in
  // cuddle-rebalance-v5.js.)
  var BOSS_REWARDS = Object.freeze([
    {
      id: "secondCup",
      icon: "☕",
      title: "Second Cup",
      description: "Once per run, when you would run out of guesses in a boss or a stage with a guess limit, you get one extra guess."
    }
    // Golden Thread was removed: toggling letters in and out of a full
    // draft read off exactly which letters were in the answer.
  ]);

  function finite(value, fallback) {
    var number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function integer(value, fallback) {
    return Math.trunc(finite(value, fallback));
  }

  function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
  }

  function unique(values) {
    return Array.from(new Set((values || []).filter(Boolean)));
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function formatMoney(value) {
    var amount = Math.round(finite(value, 0));
    return (amount < 0 ? "-$" : "$") + Math.abs(amount).toLocaleString();
  }

  function randomFor(game) {
    try {
      if (game && typeof game.random === "function") return game.random();
    } catch (error) {
      console.warn("Cuddle Coach Expansion: seeded random failed.", error);
    }
    return Math.random();
  }

  function shuffle(values, game) {
    var copy = values.slice();
    for (var index = copy.length - 1; index > 0; index -= 1) {
      var target = Math.floor(randomFor(game) * (index + 1));
      var temporary = copy[index];
      copy[index] = copy[target];
      copy[target] = temporary;
    }
    return copy;
  }

  function defaultInventory() {
    return {
      extraRow: 0,
      openingGreen: 0,
      tenLetterCull: 0,
      unlimitedMulligans: 0,
      revealThemes: 0,
      autoQuests: 0,
      doubleQuestRewards: 0,
      bossReroll: 0
    };
  }

  function defaultActiveBossKit() {
    return {
      key: null,
      extraRow: false,
      openingGreen: false,
      tenLetterCull: false,
      unlimitedMulligans: false,
      revealThemes: false,
      autoQuests: false,
      doubleQuestRewards: false,
      culledLetters: []
    };
  }

  function defaultState() {
    return {
      version: VERSION,
      possibleAnswersUnlocked: false,
      hintsPerRound: 0,
      hintStartRound: 4,
      hintCharges: 0,
      hintsUsed: 0,
      hintLettersRevealed: 0,
      hintRoundsWithUse: 0,
      lastHintRoundKey: null,
      roundKey: null,
      cuddleProgress: 0,
      cuddleThresholdStacks: 0,
      cuddleRewardTier: 0,
      meterLadderV2: true,
      bankedConsonantTests: 0,
      cuddleGreysCollected: 0,
      cuddleTriggers: 0,
      lastMeterReward: null,
      cuddleRewards: { mulligan: 0, consonant: 0, joker: 0, letter: 0, row: 0 },
      bankedMulligans: 0,
      bankedFreeLetters: 0,
      bankedYellowHints: 0,
      bankedExtraRows: 0,
      inventory: defaultInventory(),
      activeBossKit: defaultActiveBossKit(),
      shopPurchases: {},
      newBossRewardsOwned: [],
      goldenCompassUsedRoundKey: null,
      goldenCompassUses: 0,
      secondCupUsed: false,
      goldenThreadSignals: 0,
      unusedRowsPaid: 0,
      unusedRowMoney: 0,
      lastUnusedRows: 0,
      lastUnusedRowMoney: 0,
      bossRerollsUsed: 0,
      lastCompassMessage: "",
      roundThreeHintForced: false
    };
  }

  function ensureCoach(game) {
    if (!game || !game.state) return null;
    var state = game.state;
    var coach = state[STATE_KEY];
    if (!coach || typeof coach !== "object" || Array.isArray(coach)) {
      coach = defaultState();
      state[STATE_KEY] = coach;
    }
    var defaults = defaultState();
    Object.keys(defaults).forEach(function fill(key) {
      if (!(key in coach)) coach[key] = defaults[key];
    });
    coach.version = VERSION;
    coach.possibleAnswersUnlocked = Boolean(coach.possibleAnswersUnlocked);
    coach.hintsPerRound = clamp(integer(coach.hintsPerRound, 0), 0, 4);
    coach.hintStartRound = clamp(integer(coach.hintStartRound, 4), 1, 4);
    coach.hintCharges = Math.max(0, integer(coach.hintCharges, 0));
    coach.hintsUsed = Math.max(0, integer(coach.hintsUsed, 0));
    coach.hintLettersRevealed = Math.max(0, integer(coach.hintLettersRevealed, 0));
    coach.hintRoundsWithUse = Math.max(0, integer(coach.hintRoundsWithUse, 0));
    coach.cuddleProgress = Math.max(0, integer(coach.cuddleProgress, 0));
    coach.cuddleThresholdStacks = clamp(integer(coach.cuddleThresholdStacks, 0), 0, 3);
    // The meter's ladder gained a step (the consonant test) between the
    // mulligan and the Joker; older runs keep the reward they had.
    if (!coach.meterLadderV2) {
      coach.meterLadderV2 = true;
      if (integer(coach.cuddleRewardTier, 0) > 0) coach.cuddleRewardTier = integer(coach.cuddleRewardTier, 0) + 1;
    }
    coach.cuddleRewardTier = clamp(integer(coach.cuddleRewardTier, 0), 0, METER_REWARD_TOP);
    coach.bankedConsonantTests = Math.max(0, integer(coach.bankedConsonantTests, 0));
    coach.cuddleGreysCollected = Math.max(0, integer(coach.cuddleGreysCollected, 0));
    coach.cuddleTriggers = Math.max(0, integer(coach.cuddleTriggers, 0));
    if (!coach.lastMeterReward || typeof coach.lastMeterReward !== "object" || !coach.lastMeterReward.label) {
      coach.lastMeterReward = null;
    } else {
      coach.lastMeterReward = {
        seq: Math.max(0, integer(coach.lastMeterReward.seq, 0)),
        label: String(coach.lastMeterReward.label)
      };
    }
    coach.bankedMulligans = Math.max(0, integer(coach.bankedMulligans, 0));
    coach.bankedFreeLetters = Math.max(0, integer(coach.bankedFreeLetters, 0));
    coach.bankedYellowHints = Math.max(0, integer(coach.bankedYellowHints, 0));
    coach.bankedExtraRows = Math.max(0, integer(coach.bankedExtraRows, 0));
    coach.cuddleRewards = Object.assign({ mulligan: 0, consonant: 0, joker: 0, letter: 0, row: 0 }, coach.cuddleRewards || {});
    Object.keys(coach.cuddleRewards).forEach(function normalizeReward(key) {
      coach.cuddleRewards[key] = Math.max(0, integer(coach.cuddleRewards[key], 0));
    });
    coach.inventory = Object.assign(defaultInventory(), coach.inventory || {});
    Object.keys(coach.inventory).forEach(function normalizeInventory(key) {
      coach.inventory[key] = Math.max(0, integer(coach.inventory[key], 0));
    });
    coach.activeBossKit = Object.assign(defaultActiveBossKit(), coach.activeBossKit || {});
    coach.activeBossKit.culledLetters = unique(coach.activeBossKit.culledLetters || []).filter(function valid(letter) {
      return /^[A-Z]$/.test(letter);
    });
    coach.shopPurchases = coach.shopPurchases && typeof coach.shopPurchases === "object" ? coach.shopPurchases : {};
    coach.newBossRewardsOwned = unique(coach.newBossRewardsOwned || []).filter(function known(id) {
      return BOSS_REWARDS.some(function match(reward) { return reward.id === id; });
    });
    coach.unusedRowsPaid = Math.max(0, integer(coach.unusedRowsPaid, 0));
    coach.unusedRowMoney = Math.max(0, integer(coach.unusedRowMoney, 0));
    coach.lastUnusedRows = Math.max(0, integer(coach.lastUnusedRows, 0));
    coach.lastUnusedRowMoney = Math.max(0, integer(coach.lastUnusedRowMoney, 0));
    coach.goldenCompassUses = Math.max(0, integer(coach.goldenCompassUses, 0));
    coach.goldenThreadSignals = Math.max(0, integer(coach.goldenThreadSignals, 0));
    coach.bossRerollsUsed = Math.max(0, integer(coach.bossRerollsUsed, 0));
    return coach;
  }

  function resetCoachForNewRun(game) {
    game.state[STATE_KEY] = defaultState();
    return ensureCoach(game);
  }

  function activateGame(game) {
    if (!game || !game.state) return;
    activeGame = game;
    ensureCoach(game);
    queueUi();
  }

  function save(game) {
    try {
      if (game && typeof game.save === "function") game.save();
    } catch (error) {
      console.warn("Cuddle Coach Expansion: save failed.", error);
    }
  }

  function requestRender(game) {
    queueUi();
    try {
      window.dispatchEvent(new CustomEvent("cuddle:campaign-update", {
        detail: { runId: game && game.state ? game.state.runId : null }
      }));
    } catch (error) {
      console.warn("Cuddle Coach Expansion: UI update failed.", error);
    }
  }

  function roundKey(game) {
    var state = game && game.state || {};
    var boss = state.boss && state.boss.id || "normal";
    return [state.runId || "run", state.round || 1, state.secret || "", boss].join(":");
  }

  function meterThreshold(coach) {
    coach = coach || (activeGame && ensureCoach(activeGame)) || {};
    var state = activeGame && activeGame.state || {};
    var rawDifficulty = state.megaState && state.megaState.difficulty
      || state.difficulty
      || state.mode && state.mode.difficulty
      || state.settings && state.settings.difficulty
      || "medium";
    var difficulty = String(rawDifficulty).toLowerCase();
    var base = difficulty.indexOf("easy") >= 0 || difficulty.indexOf("casual") >= 0
      ? 8
      : difficulty.indexOf("hard") >= 0 || difficulty.indexOf("expert") >= 0 || difficulty.indexOf("difficult") >= 0
        ? 12
        : BASE_METER_THRESHOLD;
    var level = clamp(integer(coach.cuddleThresholdStacks, 0), 0, METER_REDUCTION.length - 1);
    // Slate III: the meter fills 2 tiles sooner.
    var schools = window.CuddleSchools;
    var slate = schools && activeGame && typeof schools.perk === "function" ? Number(schools.perk(activeGame, "meterSooner")) || 0 : 0;
    return Math.max(MIN_METER_THRESHOLD, base - METER_REDUCTION[level] - slate);
  }

  // A yellow hint: one letter of the answer you don't know yet is marked as
  // in the answer (and, like every yellow letter, stays in your hand).
  // Returns the letter, or null when every letter is already known.
  function meterYellowHint(game) {
    var state = game.state;
    var secret = String(state.secret || "").toUpperCase();
    var pool = unique(secret.split("")).filter(function unknown(letter) {
      var status = typeof game.getCardKnowledgeStatus === "function" ? game.getCardKnowledgeStatus(letter) : "unused";
      return /^[A-Z]$/.test(letter) && status !== "yellow" && status !== "green";
    });
    if (!pool.length) return null;
    var letter = shuffle(pool, game)[0];
    state.knownPresent = unique([].concat(state.knownPresent || [], [letter])).sort();
    if (window.CuddleHintFx && typeof window.CuddleHintFx.note === "function") window.CuddleHintFx.note(game, letter, "Cuddle Meter");
    if (typeof game._syncInfiniteCards === "function") game._syncInfiniteCards();
    return letter;
  }

  function meterRewardName(coach) {
    return METER_REWARD_NAMES[clamp(integer(coach.cuddleRewardTier, 0), 0, METER_REWARD_TOP)];
  }

  // Tests one random consonant the player doesn't know about yet: it's
  // marked in the answer (position unknown) or out of it, like the Free
  // Vowel Sweep does for vowels.
  function testRandomConsonant(game) {
    var state = game.state;
    var known = new Set([].concat(state.knownPresent || [], state.knownAbsent || [], state.removedLetters || []));
    (state.history || []).forEach(function seen(entry) {
      String(entry && entry.word || "").toUpperCase().split("").forEach(function add(letter) { known.add(letter); });
    });
    var pool = ALPHABET.filter(function candidate(letter) { return !VOWELS.has(letter) && !known.has(letter); });
    if (!pool.length) return { ok: false };
    var letter = pool[Math.floor(randomFor(game) * pool.length)];
    var present = String(state.secret || "").toUpperCase().indexOf(letter) !== -1;
    if (present) {
      state.knownPresent = unique([].concat(state.knownPresent || [], [letter])).sort();
      state.knownAbsent = (state.knownAbsent || []).filter(function other(item) { return item !== letter; });
    } else {
      state.knownAbsent = unique([].concat(state.knownAbsent || [], [letter])).sort();
    }
    if (typeof game._syncInfiniteCards === "function") game._syncInfiniteCards();
    return {
      ok: true,
      letter: letter,
      present: present,
      message: present ? letter + " is in the answer (position unknown)." : letter + " is not in the answer."
    };
  }

  // The heart chip counts DOWN to zero, showing how many more visible grey
  // tiles are needed before the meter fills. Filling it now bursts the meter
  // itself; there is no separate dismissible reward pop-up.
  function renderHeartBadge(game) {
    var coach = ensureCoach(game);
    if (!coach) return "";
    var threshold = meterThreshold(coach);
    var remaining = Math.max(0, threshold - Math.max(0, integer(coach.cuddleProgress, 0)));
    var progress = Math.max(0, threshold - remaining);
    var title = "Cuddle Meter " + progress + "/" + threshold + ": " + remaining + " more grey or yellow tile" + (remaining === 1 ? "" : "s") + " for " + meterRewardName(coach).toLowerCase();
    // The meter FILLS: the heart fills from the bottom as tiles come in and
    // reads "4/10". (It used to count down from 10 like lives, so a good
    // guess looked like it had cost something.)
    var heart = "M12 20.6 3.6 12.2A5.2 5.2 0 0 1 12 5.5a5.2 5.2 0 0 1 8.4 6.7z";
    var top = 22 - Math.round(22 * (threshold > 0 ? progress / threshold : 0) * 10) / 10;
    var clip = "umtMeterClip" + (renderHeartBadge.count = (renderHeartBadge.count || 0) + 1);

    return "<div class=\"cuddle-heart-badge is-meter\" title=\"" + escapeHtml(title) + "\">"
      + "<span class=\"cuddle-heart-chip\" role=\"img\" aria-label=\"" + escapeHtml(title) + "\">"
      + "<svg viewBox=\"0 0 24 22\" aria-hidden=\"true\" focusable=\"false\">"
      + "<defs><clipPath id=\"" + clip + "\"><rect x=\"0\" y=\"" + top + "\" width=\"24\" height=\"22\"/></clipPath></defs>"
      + "<path class=\"umt-meter-shell\" d=\"" + heart + "\"/>"
      + "<path class=\"umt-meter-fill\" d=\"" + heart + "\" clip-path=\"url(#" + clip + ")\"/></svg>"
      + "<b><span class=\"umt-meter-now\">" + progress + "</span><small>/" + threshold + "</small></b></span>"
      + "</div>";
  }

  // Small grey/green exclamation badge for the auto-granted Guesser Hint:
  // grey with no number when no hint is coming this run, green counting down
  // the rounds until the next auto-grant once one is unlocked.
  function renderHintBadge(game) {
    var coach = ensureCoach(game);
    if (!coach) return "";
    if (coach.hintsPerRound <= 0) {
      return "<div class=\"cuddle-hint-badge\" title=\"No Guesser Hint unlocked yet.\">"
        + "<span class=\"cuddle-hint-chip\" role=\"img\" aria-label=\"No hint available\">!</span></div>";
    }
    var roundsUntil = Math.max(0, integer(coach.hintStartRound, 1) - integer(game.state.round, 1));
    var title = roundsUntil > 0
      ? "Guesser Hint arrives in " + roundsUntil + " round" + (roundsUntil === 1 ? "" : "s") + "."
      : "Guesser Hint is active this round.";
    return "<div class=\"cuddle-hint-badge is-active\" title=\"" + escapeHtml(title) + "\">"
      + "<span class=\"cuddle-hint-chip\" role=\"img\" aria-label=\"" + escapeHtml(title) + "\">!"
      + (roundsUntil > 0 ? "<b>" + roundsUntil + "</b>" : "")
      + "</span></div>";
  }

  function hasBossReward(game, rewardId) {
    var coach = ensureCoach(game);
    return Boolean(coach && coach.newBossRewardsOwned.includes(rewardId));
  }

  function hiddenPositions(game) {
    if (typeof game._hiddenPositions === "function") return game._hiddenPositions();
    return (game.state.revealedPositions || Array(5).fill(null))
      .map(function mapPosition(letter, index) { return letter ? null : index; })
      .filter(function present(index) { return index !== null; });
  }

  function revealExactPosition(game, sourceLabel) {
    var before = (game.state.revealedPositions || []).filter(Boolean).length;
    var message = typeof game._applyRewardEffect === "function"
      ? game._applyRewardEffect("revealLocation")
      : "";
    var after = (game.state.revealedPositions || []).filter(Boolean).length;
    if (!message && after <= before) return { ok: false, error: "Every position is already known." };
    game.state.lastMessage = (sourceLabel ? sourceLabel + ": " : "") + (message || "A correct letter and position were revealed.");
    return { ok: true, message: game.state.lastMessage, revealed: Math.max(0, after - before) };
  }

  function feedbackFor(answer, guess) {
    if (Engine && typeof Engine.evaluateFeedback === "function") {
      return Engine.evaluateFeedback(answer, guess);
    }
    if (window.CuddleQuestBook && typeof window.CuddleQuestBook.evaluateFeedback === "function") {
      return window.CuddleQuestBook.evaluateFeedback(answer, guess);
    }
    var result = Array(guess.length).fill("grey");
    var counts = Object.create(null);
    answer.split("").forEach(function count(letter) { counts[letter] = (counts[letter] || 0) + 1; });
    guess.split("").forEach(function greens(letter, index) {
      if (answer[index] === letter) {
        result[index] = "green";
        counts[letter] -= 1;
      }
    });
    guess.split("").forEach(function yellows(letter, index) {
      if (result[index] === "green") return;
      if ((counts[letter] || 0) > 0) {
        result[index] = "yellow";
        counts[letter] -= 1;
      }
    });
    return result;
  }

  function entryMatchesCandidate(candidate, entry) {
    if (!entry || entry.timedOut || !entry.word || entry.fakeFeedback) return true;
    var generated = feedbackFor(candidate, String(entry.word).toUpperCase());
    if (entry.bossCounts) {
      var greens = generated.filter(function green(value) { return value === "green"; }).length;
      var yellows = generated.filter(function yellow(value) { return value === "yellow"; }).length;
      return greens === integer(entry.bossCounts.green, -1)
        && yellows === integer(entry.bossCounts.yellow, -1);
    }
    var shown = Array.isArray(entry.shownFeedback) ? entry.shownFeedback : entry.feedback;
    if (!Array.isArray(shown)) return true;
    for (var index = 0; index < shown.length; index += 1) {
      var visible = shown[index];
      if (!visible || visible === "unknown" || visible === "purple") continue;
      if (visible === "blue") {
        if (generated[index] !== "green" && generated[index] !== "yellow") return false;
      } else if (generated[index] !== visible) {
        return false;
      }
    }
    return true;
  }

  function getPossibleAnswers(game) {
    var state = game.state || {};
    var source = typeof game.getActiveWords === "function" ? game.getActiveWords() : (game.secrets || []);
    var positions = Array.isArray(state.revealedPositions) ? state.revealedPositions : [];
    var present = unique(state.knownPresent || []);
    var absent = unique(state.knownAbsent || []);
    return source.filter(function candidateFits(candidate) {
      var word = String(candidate || "").toUpperCase();
      if (!/^[A-Z]{5}$/.test(word)) return false;
      for (var index = 0; index < positions.length; index += 1) {
        if (positions[index] && word[index] !== positions[index]) return false;
      }
      if (present.some(function missing(letter) { return !word.includes(letter); })) return false;
      if (absent.some(function forbidden(letter) { return word.includes(letter); })) return false;
      return (state.history || []).every(function match(entry) {
        return entryMatchesCandidate(word, entry);
      });
    });
  }

  function useHint(game) {
    var coach = ensureCoach(game);
    if (!coach || game.state.status !== "playing") return { ok: false, error: "Hints are only available during a round." };
    if (integer(game.state.round, 1) < coach.hintStartRound) {
      return { ok: false, error: "Hints begin in round " + coach.hintStartRound + "." };
    }
    if (coach.hintCharges <= 0) return { ok: false, error: "No hints remain this round." };
    if (!hiddenPositions(game).length) return { ok: false, error: "Every position is already known." };
    var result = revealExactPosition(game, "Guesser Hint");
    if (!result.ok) return result;
    coach.hintCharges -= 1;
    coach.hintsUsed += 1;
    coach.hintLettersRevealed += Math.max(1, integer(result.revealed, 1));
    var key = roundKey(game);
    if (coach.lastHintRoundKey !== key) {
      coach.lastHintRoundKey = key;
      coach.hintRoundsWithUse += 1;
    }
    save(game);
    requestRender(game);
    return result;
  }

  // Hints used to sit as a charge the player tapped a button to redeem.
  // They now fire themselves the moment they become available -- at round
  // start once the round reaches hintStartRound, or immediately when an
  // upgrade grants a charge mid-round -- and announce themselves with a
  // dismissible pop-up instead.
  function autoGrantHints(game, coach) {
    if (!coach) return;
    var granted = 0;
    while (coach.hintCharges > 0) {
      var result = useHint(game);
      if (!result || !result.ok) break;
      granted += 1;
    }
    if (granted > 0 && game.state) {
      game.state.coachHintNotice = {
        seq: integer(game.state.coachHintNotice && game.state.coachHintNotice.seq, 0) + 1,
        count: granted
      };
    }
  }

  function useGoldenCompass(game) {
    var coach = ensureCoach(game);
    var key = roundKey(game);
    if (!hasBossReward(game, "goldenCompass")) return { ok: false, error: "Golden Compass is not unlocked." };
    if (game.state.status !== "playing") return { ok: false, error: "Golden Compass is only available during a round." };
    if (coach.goldenCompassUsedRoundKey === key) return { ok: false, error: "Golden Compass was already used this round." };
    var candidates = getPossibleAnswers(game);
    if (!candidates.length) return { ok: false, error: "No trustworthy candidate set is available yet." };
    var tested = new Set();
    (game.state.history || []).forEach(function collect(entry) {
      String(entry && entry.word || "").split("").forEach(function add(letter) { tested.add(letter); });
    });
    (game.state.knownAbsent || []).forEach(function add(letter) { tested.add(letter); });
    (game.state.knownPresent || []).forEach(function add(letter) { tested.add(letter); });
    (game.state.revealedPositions || []).filter(Boolean).forEach(function add(letter) { tested.add(letter); });
    var tally = ALPHABET.map(function score(letter) {
      return {
        letter: letter,
        count: candidates.reduce(function total(sum, word) { return sum + Number(word.includes(letter)); }, 0)
      };
    }).filter(function useful(item) { return !tested.has(item.letter) && item.count > 0; })
      .sort(function descending(a, b) { return b.count - a.count || a.letter.localeCompare(b.letter); });
    if (!tally.length) return { ok: false, error: "Every useful letter has already been tested." };
    var best = tally[0];
    var percentage = Math.round(best.count * 100 / candidates.length);
    coach.goldenCompassUsedRoundKey = key;
    coach.goldenCompassUses += 1;
    coach.lastCompassMessage = "Golden Compass points to " + best.letter + " — it appears in " + percentage + "% of the remaining answers.";
    game.state.lastMessage = coach.lastCompassMessage;
    save(game);
    requestRender(game);
    return { ok: true, message: coach.lastCompassMessage, letter: best.letter, percentage: percentage };
  }

  function applyUpgrade(game, upgradeId, source, recordHistory) {
    var coach = ensureCoach(game);
    if (recordHistory === undefined) recordHistory = true;
    var definition = UPGRADE_DEFINITIONS.find(function match(item) { return item.id === upgradeId; });
    if (!definition) return { ok: false, error: "Unknown Cuddle Coach upgrade." };
    if (definition.requiresHint && coach.hintsPerRound <= 0) {
      return { ok: false, error: "Unlock a Guesser Hint first." };
    }
    if (upgradeId === "coachPossibleAnswers") {
      // Level 2 lists the answers once 5 or fewer are left.
      var answersLevel = integer(coach.possibleAnswersLevel, coach.possibleAnswersUnlocked ? 1 : 0);
      if (answersLevel >= 2) return { ok: false, error: "Secrets Counter is already fully upgraded." };
      coach.possibleAnswersLevel = answersLevel + 1;
      coach.possibleAnswersUnlocked = true;
    } else if (upgradeId === "coachHint") {
      if (coach.hintsPerRound >= 4) return { ok: false, error: "Hints are already fully upgraded." };
      coach.hintsPerRound += 1;
      if (integer(game.state.round, 1) >= coach.hintStartRound && game.state.status === "playing") coach.hintCharges += 1;
    } else if (upgradeId === "coachEarlierHint") {
      if (coach.hintStartRound <= 1) return { ok: false, error: "Hints already begin in round 1." };
      var currentRound = integer(game.state.round, 1);
      // If this is taken before the ordinary end-of-round-three unlock, make
      // it useful on the very next numbered round rather than asking the
      // player to buy a timing reward that cannot affect the current run.
      coach.hintStartRound = Math.max(1, Math.min(coach.hintStartRound - 1, currentRound + 1));
      if (coach.hintsPerRound <= 0) coach.hintsPerRound = 1;
      if (currentRound >= coach.hintStartRound && game.state.status === "playing") {
        coach.hintCharges = Math.max(coach.hintCharges, coach.hintsPerRound);
      }
    } else if (upgradeId === "coachMeterThreshold") {
      if (coach.cuddleThresholdStacks >= 3) return { ok: false, error: "The Cuddle Meter is already at its minimum." };
      coach.cuddleThresholdStacks += 1;
    } else if (upgradeId === "coachMeterReward") {
      if (coach.cuddleRewardTier >= METER_REWARD_TOP) return { ok: false, error: "Bigger Cuddle is already at its top level." };
      coach.cuddleRewardTier += 1;
    }
    autoGrantHints(game, coach);
    if (recordHistory && Array.isArray(game.state.rewardBookHistory)) {
      game.state.rewardBookHistory.push({
        id: definition.id,
        icon: definition.icon,
        title: definition.title,
        description: definition.description,
        kind: source || "round",
        round: integer(game.state.round, 1)
      });
      game.state.rewardBookHistory = game.state.rewardBookHistory.slice(-200);
    }
    return { ok: true, definition: definition };
  }

  function upgradeIsMaxed(coach, definition) {
    if (definition.id === "coachPossibleAnswers") return integer(coach.possibleAnswersLevel, coach.possibleAnswersUnlocked ? 1 : 0) >= 2;
    if (definition.id === "coachHint") return coach.hintsPerRound >= definition.max;
    if (definition.id === "coachEarlierHint") return coach.hintStartRound <= 1;
    if (definition.id === "coachMeterThreshold") return coach.cuddleThresholdStacks >= definition.max;
    if (definition.id === "coachMeterReward") return coach.cuddleRewardTier >= definition.max;
    return false;
  }

  function eligibleUpgrades(game) {
    var coach = ensureCoach(game);
    var easy = isEasyDifficulty(game);
    return UPGRADE_DEFINITIONS.filter(function eligible(definition) {
      if (upgradeIsMaxed(coach, definition)) return false;
      if (definition.requiresHint && coach.hintsPerRound <= 0) return false;
      if (HINT_UPGRADE_IDS.has(definition.id) && !easy) return false;
      return true;
    }).map(function clone(definition) { return Object.assign({}, definition); });
  }

  function recordGreyTilesAndGrant(game) {
    var coach = ensureCoach(game);
    if (!coach) return [];
    var newlyVisible = 0;
    (game.state.history || []).forEach(function countEntry(entry) {
      if (!entry) return;
      var shown = Array.isArray(entry.shownFeedback) ? entry.shownFeedback : (entry.feedback || []);
      // Grey and yellow tiles both fill the meter.
      var visibleGreys = shown.filter(function fills(value) { return value === "grey" || value === "yellow"; }).length;
      var alreadyCounted = Math.max(0, integer(entry.cuddleCoachGreyCounted, 0));
      if (visibleGreys <= alreadyCounted) return;
      newlyVisible += visibleGreys - alreadyCounted;
      entry.cuddleCoachGreyCounted = visibleGreys;
    });
    if (!newlyVisible) return [];
    coach.cuddleGreysCollected += newlyVisible;
    coach.cuddleProgress += newlyVisible;
    var messages = [];
    var threshold = meterThreshold(coach);
    while (coach.cuddleProgress >= threshold) {
      coach.cuddleProgress -= threshold;
      coach.cuddleTriggers += 1;
      var tier = clamp(integer(coach.cuddleRewardTier, 0), 0, METER_REWARD_TOP);
      var live = game.state.status === "playing" && !game.state.pendingRoundEnd;
      var pops = [];
      // Always: a free mulligan.
      if (live) {
        var gained = typeof game.mulliganGain === "function" ? game.mulliganGain(1) : 1;
        game.state.mulligansLeft = Math.max(0, integer(game.state.mulligansLeft, 0)) + gained;
        messages.push("Cuddle Meter full: +" + gained + " free mulligan" + (gained === 1 ? "" : "s") + ".");
        pops.push("+" + gained + " mulligan" + (gained === 1 ? "" : "s"));
      } else {
        coach.bankedMulligans += 1;
        messages.push("Cuddle Meter full: a free mulligan is banked for the next round.");
        pops.push("+1 mulligan (banked)");
      }
      coach.cuddleRewards.mulligan += 1;
      // Bigger Cuddle 1: and a consonant tested.
      if (tier >= 1) {
        var test = live ? testRandomConsonant(game) : { ok: false };
        if (test.ok) {
          messages.push(test.message);
          pops.push(test.letter + (test.present ? " is in" : " is out"));
        } else {
          coach.bankedConsonantTests += 1;
          messages.push("A consonant test is banked for the next round.");
          pops.push("test (banked)");
        }
        coach.cuddleRewards.consonant = (coach.cuddleRewards.consonant || 0) + 1;
      }
      // Bigger Cuddle 2: and a Joker card.
      if (tier >= 2) {
        var jokerMessage = typeof game._applyRewardEffect === "function" ? game._applyRewardEffect("jokerToken") : "";
        messages.push(jokerMessage || "+1 Joker card.");
        coach.cuddleRewards.joker += 1;
        pops.push("+1 Joker");
      }
      // Bigger Cuddle 3: and a yellow hint, once a stage (a later fill in
      // the same stage gives everything else).
      if (tier >= 3 && coach.yellowHintStage !== roundKey(game)) {
        var yellow = live ? meterYellowHint(game) : null;
        if (yellow) {
          coach.yellowHintStage = roundKey(game);
          messages.push("Yellow hint: " + yellow + " is in the answer.");
          pops.push(yellow + " yellow");
          coach.cuddleRewards.letter += 1;
        } else if (!live && !coach.bankedYellowHints) {
          coach.bankedYellowHints = 1;
          messages.push("A yellow hint is banked for the next round.");
          pops.push("hint (banked)");
        }
      }
      var popLabel = pops.join(" · ");
      coach.lastMeterReward = { seq: coach.cuddleTriggers, label: popLabel };
    game.state.coachMeterNotice = null;
    game.state.cuddleMeterBurst = { seq: coach.cuddleTriggers, label: popLabel };
      threshold = meterThreshold(coach);
    }
    if (messages.length) game.state.lastMessage = ((game.state.lastMessage || "") + " " + messages.join(" ")).trim();
    return messages;
  }

  function applyBankedCuddles(game, coach, notes) {
    if (coach.bankedMulligans > 0) {
      var banked = typeof game.mulliganGain === "function" ? game.mulliganGain(coach.bankedMulligans) : coach.bankedMulligans;
      game.state.mulligansLeft = Math.max(0, integer(game.state.mulligansLeft, 0)) + banked;
      notes.push("Banked Cuddle Meter: +" + banked + " mulligan" + (banked === 1 ? "" : "s") + ".");
      coach.bankedMulligans = 0;
    }
    while (coach.bankedConsonantTests > 0) {
      var tested = testRandomConsonant(game);
      if (!tested.ok) break;
      notes.push("Banked Cuddle Meter: " + tested.message);
      coach.bankedConsonantTests -= 1;
    }
    if (coach.bankedYellowHints > 0 && coach.yellowHintStage !== roundKey(game)) {
      var hinted = meterYellowHint(game);
      if (hinted) {
        coach.yellowHintStage = roundKey(game);
        notes.push("Banked Cuddle Meter: " + hinted + " is in the answer.");
      }
      coach.bankedYellowHints = 0;
    }
    while (coach.bankedFreeLetters > 0 && hiddenPositions(game).length) {
      var result = revealExactPosition(game, "Banked Cuddle Meter");
      if (!result.ok) break;
      notes.push(result.message);
      coach.bankedFreeLetters -= 1;
    }
    if (coach.bankedExtraRows > 0) {
      game.state.maxGuesses = Math.max(1, integer(game.state.maxGuesses, 6) + coach.bankedExtraRows);
      notes.push("Banked Cuddle Meter: +" + coach.bankedExtraRows + " extra row" + (coach.bankedExtraRows === 1 ? "" : "s") + ".");
      coach.bankedExtraRows = 0;
    }
  }

  function chooseCullLetters(game, count) {
    var secretLetters = new Set(String(game.state.secret || "").toUpperCase().split(""));
    var permanentRemoved = new Set(game.state.removedLetters || []);
    var pool = ALPHABET.filter(function candidate(letter) {
      return !VOWELS.has(letter) && !secretLetters.has(letter) && !permanentRemoved.has(letter);
    });
    return shuffle(pool, game).slice(0, Math.min(count, pool.length));
  }

  function applyTemporaryCull(game, letters) {
    var blocked = new Set(letters);
    game.state.knownAbsent = unique([].concat(game.state.knownAbsent || [], letters)).sort();
    ["hand", "deck", "discard"].forEach(function filterPile(key) {
      if (!Array.isArray(game.state[key])) return;
      game.state[key] = game.state[key].filter(function keep(card) {
        return !blocked.has(String(card && card.glyph || "").toUpperCase());
      });
    });
    game.state.draft = [];
    if (typeof game._syncInfiniteCards === "function") game._syncInfiniteCards();
    if (typeof game.drawToHandLimit === "function") game.drawToHandLimit();
  }

  function consumeNextBossKit(game, coach) {
    if (!game.isBossRound || !game.isBossRound()) return [];
    var key = roundKey(game);
    if (coach.activeBossKit && coach.activeBossKit.key === key) return [];
    var active = defaultActiveBossKit();
    active.key = key;
    var notes = [];
    Object.keys(defaultInventory()).forEach(function consume(inventoryKey) {
      if (inventoryKey === "bossReroll") return;
      if (integer(coach.inventory[inventoryKey], 0) <= 0) return;
      coach.inventory[inventoryKey] -= 1;
      active[inventoryKey] = true;
    });
    coach.activeBossKit = active;

    if (active.extraRow) {
      game.state.maxGuesses = Math.max(1, integer(game.state.maxGuesses, 6) + 1);
      notes.push("Boss Breathing Room added one row.");
    }
    if (active.openingGreen) {
      var green = revealExactPosition(game, "Opening Green");
      notes.push(green.message || "Opening Green revealed one exact position.");
    }
    if (active.tenLetterCull) {
      active.culledLetters = chooseCullLetters(game, 5);
      applyTemporaryCull(game, active.culledLetters);
      notes.push("Five-Letter Cull removed " + active.culledLetters.join(", ") + " for this boss.");
    }
    if (active.unlimitedMulligans) {
      // The real count stays as it is: mulligans just cost nothing while
      // this is active (see mulligan below), so anything that pays for
      // leftover mulligans counts the normal number, never a placeholder.
      notes.push("Unlimited mulligans are active for this boss.");
    }
    if (active.revealThemes && window.CuddleCampaign?.queueCategoryReveal) {
      notes.push(window.CuddleCampaign.queueCategoryReveal(game, 3, "shop") || "Theme reveal requested.");
    }
    if (active.autoQuests) notes.push("Quest Autopilot is active: every boss guess completes its quest.");
    if (active.doubleQuestRewards) notes.push("Double Quest Rewards is active for this boss.");
    return notes;
  }

  function initializeRound(game, force) {
    var coach = ensureCoach(game);
    if (!coach || !game.state || !game.state.secret) return;
    var key = roundKey(game);
    if (!force && coach.roundKey === key) return;
    coach.roundKey = key;
    coach.goldenCompassUsedRoundKey = null;
    coach.lastCompassMessage = "";
    coach.hintCharges = integer(game.state.round, 1) >= coach.hintStartRound ? coach.hintsPerRound : 0;
    coach.activeBossKit = defaultActiveBossKit();
    var notes = [];
    applyBankedCuddles(game, coach, notes);
    notes = notes.concat(consumeNextBossKit(game, coach));
    if (notes.length) game.state.lastMessage = ((game.state.lastMessage || "") + " " + notes.join(" ")).trim();
    autoGrantHints(game, coach);
  }

  function currentShopRound(game) {
    var campaign = window.CuddleCampaign?.ensureCampaign?.(game);
    return campaign && campaign.activeShopRound != null ? String(campaign.activeShopRound) : String(game.state.round || 0);
  }

  function getShopDefinition(itemId) {
    return SHOP_ITEMS.find(function match(item) { return item.id === itemId; }) || null;
  }

  function buyCoachShopItem(game, item) {
    if (game.state.status !== "shop") return { ok: false, error: "No shop is open." };
    var coach = ensureCoach(game);
    var purchaseKey = currentShopRound(game);
    var purchases = Array.isArray(coach.shopPurchases[purchaseKey]) ? coach.shopPurchases[purchaseKey] : [];
    if (purchases.includes(item.id)) return { ok: false, error: "That item is sold out in this shop." };
    if (finite(game.state.cuddleMoney, 0) < item.cost) return { ok: false, error: "You need $" + item.cost + "." };
    if (item.kind === "permanent") {
      var upgrade = UPGRADE_DEFINITIONS.find(function match(definition) { return definition.id === item.upgradeId; });
      if (!upgrade) return { ok: false, error: "That badge isn't available." };
      if (upgradeIsMaxed(coach, upgrade)) return { ok: false, error: "That badge is already at its top level." };
      if (upgrade.requiresHint && coach.hintsPerRound <= 0) return { ok: false, error: "Unlock a Guesser Hint first." };
    }
    game.state.cuddleMoney = finite(game.state.cuddleMoney, 0) - item.cost;
    purchases.push(item.id);
    coach.shopPurchases[purchaseKey] = purchases;
    if (item.kind === "consumable") {
      coach.inventory[item.inventoryKey] = Math.max(0, integer(coach.inventory[item.inventoryKey], 0)) + 1;
    } else {
      var applied = applyUpgrade(game, item.upgradeId, "shop");
      if (!applied.ok) {
        game.state.cuddleMoney = finite(game.state.cuddleMoney, 0) + item.cost;
        purchases.splice(purchases.indexOf(item.id), 1);
        return applied;
      }
    }
    game.state.lastMessage = item.title + " purchased for $" + item.cost + ".";
    save(game);
    return { ok: true, message: game.state.lastMessage };
  }

  // Every boss offers its own reward (cuddle-quests.js). One the run
  // already has would be a wasted fight, so it is swapped for another boss
  // reward the run doesn't have yet.
  var BOSS_REWARD_POOL = ["cullRare", "doubleMulligans", "biggerMulligans", "questCadence", "freeVowelSweep",
    "secondCup", "revealGreen", "questDoublePick", "questPersistReward", "umtAllThemes"];

  function bossRewardOwned(game, id) {
    var state = game.state || {};
    var upgrades = state.upgrades || {};
    var coach = ensureCoach(game);
    switch (id) {
      case "doubleMulligans": return integer(upgrades.doubleMulligans, 0) > 0;
      case "biggerMulligans": return integer(upgrades.mulliganSize, 0) >= 2;
      case "questCadence": return integer(upgrades.questCadence, 0) >= 3;
      case "freeVowelSweep": return integer(upgrades.freeVowelSweep, 0) > 0;
      case "questDoublePick": return Boolean(upgrades.questDoublePick);
      case "questPersistReward": return Boolean(state.megaState && state.megaState.questPersistsForRound);
      case "umtAllThemes": return Boolean(state.cuddleRebalanceV5 && state.cuddleRebalanceV5.allThemesUnlocked);
      case "secondCup": return coach.newBossRewardsOwned.includes(id);
      case "cullRare": return (state.rewardBookHistory || []).some(function took(entry) {
        return entry && (entry.id === "cullRare" || entry.rewardId === "cullRare");
      });
      default: return false;
    }
  }

  function decorateBossOffer(game) {
    if (game.state.status !== "bossChoice" || !Array.isArray(game.state.bossOffer) || !game.state.bossOffer.length) return;
    var book = window.CuddleQuestBook;
    if (!book || typeof book.getBossReward !== "function") return;
    var taken = game.state.bossOffer.map(function rewardOf(option) { return option.rewardId; });
    game.state.bossOffer = game.state.bossOffer.map(function decorate(option) {
      if (!bossRewardOwned(game, option.rewardId)) return option;
      var swap = BOSS_REWARD_POOL.find(function fresh(id) {
        return taken.indexOf(id) < 0 && !bossRewardOwned(game, id) && book.getBossReward(id);
      });
      if (!swap) return option;
      taken.push(swap);
      return Object.assign({}, option, { rewardId: swap, reward: Object.assign({}, book.getBossReward(swap)) });
    });
  }

  function rerollBoss(game) {
    var coach = ensureCoach(game);
    if (!coach || game.state.status !== "bossChoice") return { ok: false, error: "No boss choice is open." };
    if (coach.inventory.bossReroll <= 0) return { ok: false, error: "No Boss Reroll is stored." };
    var current = Array.isArray(game.state.bossOffer) ? game.state.bossOffer.slice() : [];
    var gate = current[0] && current[0].gate;
    var excluded = unique([].concat(game.state.bossesSeen || [], current.map(function id(option) { return option.id; })));
    var choices = window.CuddleQuestBook?.bossChoices?.(game.random, excluded) || [];
    if (choices.length < 2) {
      choices = window.CuddleQuestBook?.bossChoices?.(game.random, current.map(function id(option) { return option.id; })) || [];
    }
    if (choices.length < 2) return { ok: false, error: "No different boss pair was available." };
    game.state.bossOffer = choices.slice(0, 2).map(function preserveStage(choice, index) {
      var previous = current[index] || current[0] || {};
      return Object.assign({}, choice, {
        gate: gate,
        turns: previous.turns || choice.turns,
        secondsPerGuess: choice.id === "quickMode" ? (previous.secondsPerGuess || choice.secondsPerGuess || 60) : choice.secondsPerGuess
      });
    });
    decorateBossOffer(game);
    coach.inventory.bossReroll -= 1;
    coach.bossRerollsUsed += 1;
    game.state.lastMessage = "Boss Reroll drew two new opponents.";
    save(game);
    requestRender(game);
    return { ok: true, message: game.state.lastMessage };
  }

  // Same split as the money layer's rowMoney: a row shows what that guess
  // earned; solve rewards go to the cash-out's "Solving bonus" box. (The
  // unused-row money is paid as its own BONUS rows here.)
  function rowMoneyWithoutUnusedBonus(entry) {
    if (!entry) return 0;
    if (typeof window.CuddleMoneyMode?.rowMoney === "function") {
      return window.CuddleMoneyMode.rowMoney(entry);
    }
    return finite(entry.scoreDelta, 0)
      + finite(entry.questBonus, 0)
      + finite(entry.questFinalBonus, 0)
      + finite(entry.cuddleQuestBonus, 0)
      + finite(entry.coachDoubleQuestBonus, 0)
      - finite(entry.questTrialPenalty, 0)
      - finite(entry.ratchetQuestPenalty, 0)
      - finite(entry.latePenalty, 0);
  }


  // Each row carries the labelled lines behind its figure so the cash-out
  // screen's tap-to-open breakdown still adds up after this rebuild.
  function breakdownFor(entry) {
    if (typeof window.CuddleMoneyMode?.rowBreakdown !== "function") return [];
    try {
      return window.CuddleMoneyMode.rowBreakdown(entry) || [];
    } catch (error) {
      return [];
    }
  }

  function rebuildPendingPayout(game, unusedRows, perRow) {
    var moneyMode = game.state.cuddleMoneyMode;
    var payload = moneyMode && moneyMode.pendingPayout;
    if (!payload || !Array.isArray(payload.rows)) return;
    var history = Array.isArray(game.state.history) ? game.state.history : [];
    payload.rows = history.map(function realRow(entry, index) {
      return {
        index: index,
        word: String(entry && entry.word || "").toUpperCase(),
        feedback: (entry && (entry.shownFeedback || entry.feedback) || []).slice(),
        timedOut: Boolean(entry && entry.timedOut),
        late: Boolean(entry && finite(entry.latePenalty, 0) > 0),
        amount: Math.round(rowMoneyWithoutUnusedBonus(entry)),
        breakdown: breakdownFor(entry)
      };
    });
    // The guesses you didn't need, as one row: "BONUS ×4  +40" (it used
    // to be one identical row per unused guess).
    if (unusedRows > 0) {
      payload.rows.push({
        index: "unused",
        word: "SPARE",
        feedback: ["green", "green", "green", "green", "green"],
        timedOut: false,
        amount: Math.round(perRow * unusedRows),
        bonusRow: true,
        bonusCount: unusedRows,
        breakdown: [{ label: unusedRows + " spare guess" + (unusedRows === 1 ? "" : "es"), detail: Math.round(perRow) + " points each", amount: Math.round(perRow * unusedRows) }]
      });
    }
    payload.to = Math.round(finite(game.state.score, 0));
    payload.total = Math.round(payload.to - finite(payload.from, 0));
    var allocated = payload.rows.reduce(function sum(total, row) { return total + finite(row.amount, 0); }, 0);
    // Anything the guess rows don't account for is a stage-level reward,
    // so it is left to the cash-out's own "Stage bonus" box below the rows
    // rather than being added onto the last guess. Folding it in there put
    // the same points on screen twice -- inside that row and again in the
    // box -- which reads as double counting even when the total is right.
    payload.stageBonus = payload.total - allocated;
  }

  var BONUS_ROW_POINTS = 10;

  function applyUnusedRowMoney(game, entry, maxGuessesBefore) {
    var coach = ensureCoach(game);
    var rules = typeof game.getRulesSummary === "function" ? game.getRulesSummary() : {};
    var unusedRows = Math.max(0, integer(maxGuessesBefore, 6) - integer(game.state.guessesUsed, 0));
    // Each spare row pays as five greens here (a BONUS row); the engine's
    // own early bonus (5 per spare guess) stays on entry.earlyBonus and is
    // shown in the bonus box as "Solved N guesses early".
    // Five greens at the base rate: a flat 10. Green upgrades (Colour
    // Surge, Richer Colours) raise real greens, not every spare row too --
    // multiplied through the spare rows they swamped every other power.
    var perRow = BONUS_ROW_POINTS;
    var desired = Math.round(unusedRows * perRow);
    var early = Math.round(finite(entry && entry.earlyBonus, 0));
    var adjustment = desired;
    if (entry) {
      entry.unusedRows = unusedRows;
      entry.unusedRowValue = perRow;
      entry.unusedRowBonus = desired;
    }
    game.state.score = finite(game.state.score, 0) + adjustment;
    game.state.roundScore = finite(game.state.roundScore, 0) + adjustment;
    if (game.state.pendingRoundEnd) {
      game.state.pendingRoundEnd.score = game.state.score;
      game.state.pendingRoundEnd.earlyBonus = early + desired;
    }
    if (game.state.lastRoundSummary) {
      game.state.lastRoundSummary.score = game.state.score;
      game.state.lastRoundSummary.roundScore = game.state.roundScore;
      game.state.lastRoundSummary.earlyBonus = early + desired;
      game.state.lastRoundSummary.unusedRows = unusedRows;
      game.state.lastRoundSummary.unusedRowValue = perRow;
    }
    coach.unusedRowsPaid += unusedRows;
    coach.unusedRowMoney += desired;
    coach.lastUnusedRows = unusedRows;
    coach.lastUnusedRowMoney = desired;
    if (unusedRows > 0) {
      game.state.lastMessage = ((game.state.lastMessage || "") + " " + unusedRows + " spare guess" + (unusedRows === 1 ? "" : "es") + ": +" + desired + " points (" + perRow + " each).").trim();
    }
    rebuildPendingPayout(game, unusedRows, perRow);
  }

  function applyDoubleQuestReward(game, entry, wasBoss, activeBefore) {
    if (!activeBefore || !activeBefore.doubleQuestRewards || !entry || !entry.questComplete) return;
    if (game.state.status === "questReward") {
      game.state.questRewardPicksRemaining = Math.max(2, integer(game.state.questRewardPicksRemaining, 1));
    }
    if (!wasBoss) {
      var base = finite(entry.questBonus, 0) + finite(entry.questFinalBonus, 0);
      if (base > 0 && !entry.coachDoubleQuestBonus) {
        entry.coachDoubleQuestBonus = base;
        game.state.score += base;
        game.state.roundScore += base;
        if (game.state.pendingRoundEnd) game.state.pendingRoundEnd.score = game.state.score;
      }
    }
  }

  function rescueOutOfGuesses(game) {
    var coach = ensureCoach(game);
    if (!game.state.pendingRoundEnd || game.state.pendingRoundEnd.type !== "outOfGuesses") return false;
    recordGreyTilesAndGrant(game);
    if (!game.state.pendingRoundEnd) return true;
    // One rescue a run per level (an old save's used flag counts as one).
    var cups = Math.max(1, integer(coach.secondCupLevel, 0));
    var cupsUsed = integer(coach.secondCupUses, coach.secondCupUsed ? 1 : 0);
    if (hasBossReward(game, "secondCup") && cupsUsed < cups) {
      coach.secondCupUses = cupsUsed + 1;
      coach.secondCupUsed = coach.secondCupUses >= cups;
      game.state.maxGuesses = Math.max(1, integer(game.state.maxGuesses, 6) + 1);
      // A strict stage's limit is the world's window, not the board's rows,
      // so the rescue row has to raise that limit too (see _hardGuessLimit
      // below) -- otherwise the next guess is refused and the stage hangs.
      var rescue = game.state.umtRescueRows;
      var stageKey = String(game.state.round || 0) + ":" + String(game.state.secret || "");
      game.state.umtRescueRows = { key: stageKey, rows: (rescue && rescue.key === stageKey ? integer(rescue.rows, 0) : 0) + 1 };
      game.state.pendingRoundEnd = null;
      game.state.status = "playing";
      game.state.failureReason = null;
      game.state.lastMessage = ((game.state.lastMessage || "") + " Second Cup opened one final rescue row.").trim();
      if (typeof game._ensureQuestForNextGuess === "function") game._ensureQuestForNextGuess();
      save(game);
      return true;
    }
    return false;
  }

  // Rescue rows (Second Cup) on a strict stage extend its limit.
  var originalHardGuessLimit = proto._hardGuessLimit;
  if (typeof originalHardGuessLimit === "function") {
    proto._hardGuessLimit = function hardGuessLimitWithRescueRows() {
      var base = originalHardGuessLimit.apply(this, arguments);
      var state = this.state;
      var rescue = state && state.umtRescueRows;
      if (!Number.isFinite(base) || !rescue || (this.isBossRound && this.isBossRound())) return base;
      return rescue.key === String(state.round || 0) + ":" + String(state.secret || "") ? base + integer(rescue.rows, 0) : base;
    };
  }

  function installQuestBookExtensions() {
    var book = window.CuddleQuestBook;
    if (!book || book.__cuddleCoachExpansion) return;
    var originalEvaluate = book.evaluateQuest;
    var originalGetBossReward = book.getBossReward;
    var combinedRewards = unique([].concat(book.BOSS_REWARDS || [], BOSS_REWARDS).map(function key(item) { return item && item.id; }))
      .map(function recover(id) {
        return BOSS_REWARDS.find(function custom(item) { return item.id === id; })
          || (book.BOSS_REWARDS || []).find(function original(item) { return item.id === id; });
      }).filter(Boolean);
    var replacement = Object.assign({}, book, {
      __cuddleCoachExpansion: true,
      BOSS_REWARDS: combinedRewards,
      getBossReward: function getBossRewardCoach(rewardId) {
        return BOSS_REWARDS.find(function match(item) { return item.id === rewardId; })
          || (typeof originalGetBossReward === "function" ? originalGetBossReward.call(book, rewardId) : null);
      },
      evaluateQuest: function evaluateQuestCoach(quest, context) {
        var game = activeGame;
        var coach = game && game.state ? ensureCoach(game) : null;
        if (coach && coach.activeBossKit && coach.activeBossKit.autoQuests && game.isBossRound && game.isBossRound()) return true;
        return typeof originalEvaluate === "function" ? originalEvaluate.call(book, quest, context) : false;
      }
    });
    window.CuddleQuestBook = Object.freeze(replacement);
  }

  installQuestBookExtensions();

  var originalHydrate = proto._hydrateState;
  proto._hydrateState = function hydrateCuddleCoachExpansion() {
    var result = typeof originalHydrate === "function" ? originalHydrate.apply(this, arguments) : undefined;
    ensureCoach(this);
    activateGame(this);
    if (this.state?.status === "bossChoice") decorateBossOffer(this);
    initializeRound(this, false);
    return result;
  };

  var originalLoad = Game.load;
  if (typeof originalLoad === "function") {
    Game.load = function loadCuddleCoachExpansion() {
      var game = originalLoad.apply(this, arguments);
      if (game) {
        activateGame(game);
        if (game.state?.status === "bossChoice") decorateBossOffer(game);
        initializeRound(game, false);
      }
      return game;
    };
  }

  var originalStartNew = proto.startNew;
  proto.startNew = function startNewCuddleCoachExpansion() {
    var result = originalStartNew.apply(this, arguments);
    resetCoachForNewRun(this);
    activateGame(this);
    initializeRound(this, true);
    save(this);
    return typeof this.getSnapshot === "function" ? this.getSnapshot() : result;
  };

  var originalBeginRound = proto._beginRound;
  proto._beginRound = function beginRoundCuddleCoachExpansion() {
    var result = originalBeginRound.apply(this, arguments);
    activateGame(this);
    initializeRound(this, true);
    save(this);
    return result;
  };

  var originalBaseDeckGlyphs = proto._baseDeckGlyphs;
  if (typeof originalBaseDeckGlyphs === "function") {
    proto._baseDeckGlyphs = function baseDeckGlyphsCuddleCoachExpansion() {
      var glyphs = originalBaseDeckGlyphs.apply(this, arguments) || [];
      var coach = ensureCoach(this);
      var culled = new Set(coach && coach.activeBossKit && coach.activeBossKit.culledLetters || []);
      if (!culled.size || !this.isBossRound || !this.isBossRound()) return glyphs;
      return glyphs.filter(function keepGlyph(letter) { return !culled.has(String(letter || "").toUpperCase()); });
    };
  }

  var originalGetActiveWords = proto.getActiveWords;
  proto.getActiveWords = function getActiveWordsCuddleCoachExpansion() {
    var words = typeof originalGetActiveWords === "function" ? originalGetActiveWords.apply(this, arguments) : (this.secrets || []).slice();
    var coach = ensureCoach(this);
    var culled = new Set(coach && coach.activeBossKit && coach.activeBossKit.culledLetters || []);
    if (!culled.size || !this.isBossRound || !this.isBossRound()) return words;
    return words.filter(function keep(word) {
      return !Array.from(culled).some(function blocked(letter) { return word.includes(letter); });
    });
  };

  var originalUpgradeCatalog = proto._upgradeCatalog;
  proto._upgradeCatalog = function upgradeCatalogCuddleCoachExpansion() {
    var base = typeof originalUpgradeCatalog === "function" ? originalUpgradeCatalog.apply(this, arguments) : [];
    var existing = new Set((base || []).map(function id(item) { return item && item.id; }));
    return (base || []).concat(eligibleUpgrades(this).filter(function notDuplicate(item) { return !existing.has(item.id); }));
  };

  function isNormalRoundThreeReward(game) {
    return game.state?.upgradePhase === "round"
      && integer(game.state?.lastRoundSummary?.round, 0) === 3
      && !game.state?.lastClearedBossGate;
  }

  var originalGenerateUpgradeChoices = proto._generateUpgradeChoices;
  proto._generateUpgradeChoices = function generateUpgradeChoicesCuddleCoachExpansion() {
    var choices = typeof originalGenerateUpgradeChoices === "function" ? originalGenerateUpgradeChoices.apply(this, arguments) : [];
    choices = Array.isArray(choices) ? choices.slice() : [];
    return choices;
  };

  var originalChooseUpgrade = proto.chooseUpgrade;
  proto.chooseUpgrade = function chooseUpgradeCuddleCoachExpansion(choiceKey) {
    if (this.state?.status !== "upgrade") return originalChooseUpgrade.apply(this, arguments);
    var choice = (this.state.upgradeChoices || []).find(function match(item) { return item && item.key === choiceKey; });
    var custom = choice && UPGRADE_DEFINITIONS.find(function match(item) { return item.id === choice.id; });
    if (!custom) return originalChooseUpgrade.apply(this, arguments);
    var phase = this.state.upgradePhase;
    var echoArmed = Boolean(this.state.pendingRewardEcho);
    var result = applyUpgrade(this, custom.id, "round", true);
    if (!result.ok) return result;
    var applications = 1;
    if (echoArmed) {
      this.state.pendingRewardEcho = false;
      // Reward Echo lives in the existing engine. Custom Coach rewards are
      // handled by this outer extension, so replay their effect explicitly
      // rather than silently consuming or bypassing an armed Echo.
      for (var echo = 0; echo < 1; echo += 1) {
        var repeated = applyUpgrade(this, custom.id, "echo", false);
        if (!repeated.ok) break;
        applications += 1;
      }
    }
    this.state.lastMessage = custom.title + " acquired."
      + (echoArmed ? " Reward Echo applied it " + applications + " time" + (applications === 1 ? "" : "s") + "." : "");
    this.state.upgradeChoices = [];
    this.state.upgradePhase = null;
    this.state.upgradeMilestone = null;
    if (typeof this._advanceRound === "function") this._advanceRound();
    save(this);
    requestRender(this);
    return { ok: true, message: this.state.lastMessage };
  };

  var originalGetUpgradeSummary = proto.getUpgradeSummary;
  if (typeof originalGetUpgradeSummary === "function") {
    proto.getUpgradeSummary = function getUpgradeSummaryCuddleCoachExpansion() {
      var lines = originalGetUpgradeSummary.apply(this, arguments) || [];
      var coach = ensureCoach(this);
      lines = lines.slice();
      lines.push("Secrets remaining: " + (coach.possibleAnswersUnlocked ? "unlocked" : "locked"));
      lines.push("Hints: " + coach.hintsPerRound + " per round from round " + coach.hintStartRound);
      if (coach.newBossRewardsOwned.length) lines.push("Coach boss rewards: " + coach.newBossRewardsOwned.join(", "));
      return lines;
    };
  }

  var originalGetShop = proto.getCuddleShop;
  if (typeof originalGetShop === "function") {
    proto.getCuddleShop = function getCuddleShopCoachExpansion() {
      var shop = originalGetShop.apply(this, arguments);
      var coach = ensureCoach(this);
      var purchaseKey = currentShopRound(this);
      var purchases = new Set(coach.shopPurchases[purchaseKey] || []);
      var money = finite(this.state.cuddleMoney, 0);
      var extra = SHOP_ITEMS.map(function build(item) {
        var maxed = false;
        if (item.kind === "permanent") {
          var definition = UPGRADE_DEFINITIONS.find(function match(def) { return def.id === item.upgradeId; });
          maxed = definition ? upgradeIsMaxed(coach, definition) : true;
          if (definition?.requiresHint && coach.hintsPerRound <= 0) maxed = true;
        }
        return Object.assign({}, item, {
          purchased: purchases.has(item.id) || maxed,
          affordable: money >= item.cost && !maxed,
          coachKind: item.kind
        });
      });
      return Object.assign({}, shop, { items: (shop.items || []).concat(extra) });
    };
  }

  var originalBuyShopItem = proto.buyCuddleShopItem;
  if (typeof originalBuyShopItem === "function") {
    proto.buyCuddleShopItem = function buyCuddleShopItemCoachExpansion(itemId) {
      var custom = getShopDefinition(itemId);
      if (!custom) return originalBuyShopItem.apply(this, arguments);
      return buyCoachShopItem(this, custom);
    };
  }

  var originalOpenBossGate = proto._openBossGate;
  proto._openBossGate = function openBossGateCuddleCoachExpansion() {
    var opened = originalOpenBossGate.apply(this, arguments);
    if (opened) {
      activateGame(this);
      decorateBossOffer(this);
      save(this);
    }
    return opened;
  };

  proto.rerollCuddleBoss = function rerollCuddleBoss() {
    return rerollBoss(this);
  };

  var originalApplyBossReward = proto._applyBossReward;
  proto._applyBossReward = function applyBossRewardCuddleCoachExpansion(rewardId) {
    var reward = BOSS_REWARDS.find(function match(item) { return item.id === rewardId; });
    if (!reward) return originalApplyBossReward.apply(this, arguments);
    var coach = ensureCoach(this);
    if (!coach.newBossRewardsOwned.includes(rewardId)) coach.newBossRewardsOwned.push(rewardId);
    if (rewardId === "secondCup") {
      coach.secondCupLevel = Math.min(2, Math.max(1, integer(coach.secondCupLevel, 0) + 1));
      coach.secondCupUsed = integer(coach.secondCupUses, 0) >= coach.secondCupLevel;
    }
    return reward.title + " unlocked. " + reward.description;
  };

  // Every openingClue stack fires _applyOpeningClue() once per round (see
  // cuddle-engine.js's _beginRound) for a free yellow (presence-only)
  // reveal. Once Clear Sight is owned, redirect each of those triggers into
  // a full position reveal instead -- the same effect a Guesser Hint or
  // Position Peek grants -- so Margin Note now hands out green, not yellow.
  var originalApplyOpeningClue = proto._applyOpeningClue;
  if (typeof originalApplyOpeningClue === "function") {
    proto._applyOpeningClue = function applyOpeningClueCuddleCoachExpansion() {
      if (!hasBossReward(this, "clearSight") || typeof this._applyRewardEffect !== "function") {
        return originalApplyOpeningClue.apply(this, arguments);
      }
      return "Margin Note (Clear Sight): " + this._applyRewardEffect("revealLocation");
    };
  }

  var originalEnsureQuest = proto._ensureQuestForNextGuess;
  proto._ensureQuestForNextGuess = function ensureQuestCuddleCoachExpansion() {
    var result = originalEnsureQuest.apply(this, arguments);
    var coach = ensureCoach(this);
    if (!coach?.activeBossKit?.autoQuests || !this.isBossRound || !this.isBossRound()
        || this.state.status !== "playing" || this.state.activeQuest) return result;
    var nextGuess = integer(this.state.guessesUsed, 0) + 1;
    var max = typeof this._effectiveMaxGuesses === "function" ? this._effectiveMaxGuesses() : integer(this.state.maxGuesses, 6);
    if (nextGuess > max) return result;
    this.state.activeQuest = window.CuddleQuestBook?.createQuest?.({
      feasibleWords: typeof this.getFeasibleWords === "function" ? this.getFeasibleWords() : [],
      secret: this.state.secret,
      history: this.state.history,
      knownAbsent: this.state.knownAbsent,
      knownPresent: this.state.knownPresent,
      revealedPositions: this.state.revealedPositions,
      rareLetters: typeof this.getRareLetters === "function" ? this.getRareLetters() : [],
      random: this.random
    }) || {
      id: "coachAutoQuest",
      icon: "✅",
      title: "Quest Autopilot",
      description: "Any valid word. Auto-completes."
    };
    return result;
  };

  // Regular Wordle Hands (a boss supply): mulligans are free this fight.
  proto.hasUnlimitedMulligans = function hasUnlimitedMulligans() {
    var coach = ensureCoach(this);
    return Boolean(coach?.activeBossKit?.unlimitedMulligans && this.isBossRound && this.isBossRound());
  };

  var originalMulligan = proto.mulligan;
  proto.mulligan = function mulliganCuddleCoachExpansion(cardIds) {
    var coach = ensureCoach(this);
    var unlimited = Boolean(coach?.activeBossKit?.unlimitedMulligans && this.isBossRound && this.isBossRound());
    if (!unlimited) return originalMulligan.apply(this, arguments);
    var oldBoss = this.state.boss;
    var oldMulligans = integer(this.state.mulligansLeft, 0);
    // Saves from before this fix parked 999 here; give back the usual count.
    if (oldMulligans >= 999 && typeof this.getMulliganAllowance === "function") oldMulligans = this.getMulliganAllowance();
    this.state.mulligansLeft = oldMulligans + 1;
    if (oldBoss?.id === "noMulligans") this.state.boss = Object.assign({}, oldBoss, { id: "coachUnlimitedMulligans" });
    var result;
    try {
      result = originalMulligan.call(this, cardIds);
    } finally {
      this.state.boss = oldBoss;
      // A free mulligan: the count is exactly what it was.
      this.state.mulligansLeft = oldMulligans;
    }
    if (result?.ok) {
      this.state.lastMessage = "Unlimited boss mulligan used.";
      save(this);
    }
    return result;
  };

  var originalResolvePending = proto._resolvePendingRoundEnd;
  proto._resolvePendingRoundEnd = function resolvePendingCuddleCoachExpansion() {
    activateGame(this);
    recordGreyTilesAndGrant(this);
    if (rescueOutOfGuesses(this)) {
      requestRender(this);
      return undefined;
    }
    return originalResolvePending.apply(this, arguments);
  };

  var originalSubmitDraft = proto.submitDraft;
  proto.submitDraft = function submitDraftCuddleCoachExpansion() {
    activateGame(this);
    var wasBoss = Boolean(this.isBossRound && this.isBossRound());
    // The "unused guess" bonus below is measured against the solve-speed
    // threshold (tiered by boss progress -- see cuddle-engine.js's
    // _solveGuessThreshold), not _effectiveMaxGuesses(), which is a
    // completely separate number: the round's actual guess allowance,
    // nudged up/down by challenges and rewards, and no longer even a hard
    // cap for a normal round. Using that here would have paid out on
    // whatever the allowance happened to be instead of the intended
    // fixed-by-difficulty bar.
    var maxBefore = typeof this._solveGuessThreshold === "function" ? this._solveGuessThreshold() : 6;
    var coachBefore = ensureCoach(this);
    var activeBefore = Object.assign({}, coachBefore.activeBossKit || {});
    var result = originalSubmitDraft.apply(this, arguments);
    if (!result?.ok) return result;
    var entry = this.state.history && this.state.history[this.state.history.length - 1];
    recordGreyTilesAndGrant(this);
    applyDoubleQuestReward(this, entry, wasBoss, activeBefore);
    if (result.solved && entry) applyUnusedRowMoney(this, entry, maxBefore);
    if (activeBefore.doubleQuestRewards && entry?.questComplete && this.state.status === "questReward") {
      this.state.questRewardPicksRemaining = Math.max(2, integer(this.state.questRewardPicksRemaining, 1));
    }
    save(this);
    queueUi();
    return result;
  };

  var originalForfeit = proto.forfeitGuess;
  if (typeof originalForfeit === "function") {
    proto.forfeitGuess = function forfeitGuessCuddleCoachExpansion() {
      activateGame(this);
      var result = originalForfeit.apply(this, arguments);
      if (result?.ok) {
        recordGreyTilesAndGrant(this);
        save(this);
      }
      return result;
    };
  }

  function insertAfter(reference, element) {
    if (!reference || !reference.parentNode) return;
    reference.parentNode.insertBefore(element, reference.nextSibling);
  }

  function makeElement(html) {
    var template = document.createElement("template");
    template.innerHTML = html.trim();
    return template.content.firstElementChild;
  }

  function renderCoachPanel(game, coach) {
    var root = document.getElementById("cuddleRoot");
    if (!root) return;
    var board = root.querySelector(".cuddle-board");
    var existing = document.getElementById("cuddleCoachPanel");
    if (!board || game.state.status !== "playing") {
      if (existing) existing.remove();
      return;
    }
    var compassOwned = hasBossReward(game, "goldenCompass");
    var compassUsed = coach.goldenCompassUsedRoundKey === roundKey(game);
    // The panel used to always render, if only for its "Coach statistics"
    // summary box -- that box is gone, the Guesser Hint now
    // auto-fires with its own header badge and pop-up instead of a button
    // here, and Possible Answers moved to the inline "Secrets remaining"
    // readout next to the theme badge (see secretsRemainingInline, consumed
    // by cuddle-campaign.js's insertMap) instead of its own white box -- so
    // with Golden Compass not owned there is nothing left to show at all.
    if (!compassOwned) {
      if (existing) existing.remove();
      return;
    }
    var signature = JSON.stringify({
      round: game.state.round,
      status: game.state.status,
      compass: compassOwned,
      compassUsed: compassUsed
    });
    if (existing && existing.dataset.coachSignature === signature) return;
    var html = "<aside id=\"cuddleCoachPanel\" class=\"cuddle-coach-panel\" data-coach-signature=\"" + escapeHtml(signature) + "\" aria-label=\"Cuddle assistance\">";
    html += "<section class=\"cuddle-coach-actions\">";
    html += "<button type=\"button\" class=\"cuddle-coach-action\" data-cuddle-coach-action=\"use-compass\" " + (compassUsed ? "disabled" : "") + ">"
      + "<span>🧭</span><span><b>Golden Compass</b><small>" + (compassUsed ? "Used this round" : "Find the best untested letter") + "</small></span></button>";
    html += "</section>";
    html += "</aside>";
    var next = makeElement(html);
    if (existing) existing.replaceWith(next);
    else insertAfter(board, next);
  }

  // Plain inline text next to the theme badge -- deliberately not a pill
  // chip like the theme/quest badges (see cuddle.css's
  // .cuddle-secrets-remaining), since the count is meant to read as a
  // quieter, secondary readout rather than another badge competing for
  // attention.
  function secretsRemainingInline(game) {
    var coach = ensureCoach(game);
    if (!coach || !coach.possibleAnswersUnlocked) return "";
    if (!game.state || game.state.status !== "playing") return "";
    var answers = getPossibleAnswers(game);
    var count = answers.length;
    // Level 2: the answers themselves, once 5 or fewer are left.
    var listed = integer(coach.possibleAnswersLevel, 1) >= 2 && count > 0 && count <= 5
      ? ": " + answers.map(function upper(word) { return String(word).toUpperCase(); }).join(", ")
      : "";
    return "<span class=\"cuddle-secrets-remaining\">Secrets remaining: " + count.toLocaleString() + escapeHtml(listed) + "</span>";
  }

  function enhanceShop(game, coach) {
    var root = document.getElementById("cuddleRoot");
    if (!root || game.state.status !== "shop") return;
    var introHeading = root.querySelector(".cuddle-shop-intro h2");
    var introText = root.querySelector(".cuddle-shop-intro p");
    if (introHeading && introHeading.textContent !== "Prepare for the next boss or improve the whole run") introHeading.textContent = "Prepare for the next boss or improve the whole run";
    var shopCopy = "Boss supplies are one-time and wait for the next boss round. Permanent upgrades apply for the rest of this run. Each item is stocked once at this stop.";
    if (introText && introText.textContent !== shopCopy) introText.textContent = shopCopy;
    var grid = root.querySelector(".cuddle-shop-grid");
    if (grid && !grid.querySelector(".cuddle-coach-shop-heading")) {
      var firstCustom = grid.querySelector('[data-shop-item-id="coachBossTenLetterCull"]');
      if (firstCustom) {
        var general = makeElement("<h3 class=\"cuddle-coach-shop-heading\">General one-use supplies</h3>");
        grid.insertBefore(general, grid.firstChild);
        var boss = makeElement("<h3 class=\"cuddle-coach-shop-heading is-boss\">For the next boss</h3>");
        grid.insertBefore(boss, firstCustom);
      }
      var firstPermanent = grid.querySelector('[data-shop-item-id="coachShopPossibleAnswers"]');
      if (firstPermanent) {
        var permanent = makeElement("<h3 class=\"cuddle-coach-shop-heading is-permanent\">Permanent run upgrades</h3>");
        grid.insertBefore(permanent, firstPermanent);
      }
    }
    // Later layers can stock this shop too (see CuddleRebalanceV5.shopItems).
    // They sit under the same headings, so they need the same corner badge --
    // classifying only our own items would leave theirs visibly bare.
    var external = Array.isArray(window.CuddleRebalanceV5?.shopItems) ? window.CuddleRebalanceV5.shopItems : [];
    SHOP_ITEMS.concat(external).forEach(function classify(item) {
      if (!item || !item.kind) return;
      var button = root.querySelector('[data-shop-item-id="' + item.id + '"]');
      if (button) button.classList.add("is-coach-shop-item", "is-" + item.kind);
    });
    var inventory = root.querySelector(".cuddle-shop-inventory");
    if (inventory) {
      inventory.querySelectorAll(".cuddle-coach-inventory-chip").forEach(function remove(element) { element.remove(); });
      var labels = {
        extraRow: "Boss +row",
        openingGreen: "Boss green",
        tenLetterCull: "Boss 5-cull",
        unlimitedMulligans: "Boss ∞ mulligans",
        revealThemes: "Boss themes",
        autoQuests: "Boss auto-quests",
        doubleQuestRewards: "Boss double quests",
        bossReroll: "Boss reroll"
      };
      Object.keys(labels).forEach(function badge(key) {
        var count = integer(coach.inventory[key], 0);
        if (count <= 0) return;
        inventory.insertAdjacentHTML("beforeend", "<span class=\"cuddle-shop-inventory-chip cuddle-coach-inventory-chip\">" + escapeHtml(labels[key]) + " ×" + count + "</span>");
      });
    }
  }

  function enhanceBossChoice(game, coach) {
    var root = document.getElementById("cuddleRoot");
    if (!root || game.state.status !== "bossChoice") return;
    var modal = root.querySelector(".cuddle-boss-modal");
    if (!modal) return;
    var existing = document.getElementById("cuddleCoachBossReroll");
    if (coach.inventory.bossReroll > 0 && !existing) {
      modal.insertAdjacentHTML("beforeend", "<button id=\"cuddleCoachBossReroll\" type=\"button\" class=\"cuddle-btn cuddle-btn-ghost cuddle-coach-reroll\" data-cuddle-coach-action=\"reroll-boss\">🎲 Reroll both bosses (" + coach.inventory.bossReroll + ")</button>");
    }
  }

  function enhanceStartingBonusCopy(root) {
    var overlay = root.querySelector("#cuddleMoneyStarterOverlay");
    if (!overlay) return;
    var kicker = overlay.querySelector(".cuddle-money-kicker");
    var heading = overlay.querySelector("h2");
    var paragraph = overlay.querySelector("p");
    if (kicker && kicker.textContent !== "STARTING BONUS") kicker.textContent = "STARTING BONUS";
    if (heading && heading.textContent !== "Choose your Starting Bonus!") heading.textContent = "Choose your Starting Bonus!";
    if (paragraph && paragraph.textContent !== "Choose one permanent bonus before your first Cuddle.") paragraph.textContent = "Choose one permanent bonus before your first Cuddle.";
  }

  function enhanceUpgradeCopy(game) {
    if (game.state.status !== "upgrade" || !isNormalRoundThreeReward(game)) return;
    var root = document.getElementById("cuddleRoot");
    var hintButton = root && root.querySelector('[data-upgrade-key="coachHint"]');
    if (hintButton && ensureCoach(game).hintsPerRound <= 0) {
      hintButton.classList.add("is-guaranteed-hint");
      var small = hintButton.querySelector("small");
      if (small && !small.textContent.includes("Guaranteed")) small.textContent += " Guaranteed in the round-3 reward offer.";
    }
  }

  // Golden Thread is retired (a full draft's hum gave the answer's letters
  // away); this only clears the glow from a run saved while it was owned.
  function updateGoldenThread() {
    var board = document.querySelector("#cuddleRoot .cuddle-board.is-golden-thread-live");
    if (board) board.classList.remove("is-golden-thread-live");
  }

  // A small banner that sweeps across the screen the moment a hint is
  // unlocked, on top of (not instead of) the dismissible corner toast --
  // green for the Guesser Hint's exact-position reveal. Keyed off
  // coachHintNotice.seq so it fires once per grant, not once per render.
  var lastHintBannerSeq = 0;
  function renderHintSweepBanner(game) {
    var notice = game && game.state && game.state.coachHintNotice;
    var seq = notice ? integer(notice.seq, 0) : 0;
    if (!seq || seq === lastHintBannerSeq) return;
    lastHintBannerSeq = seq;
    var root = document.getElementById("cuddleRoot");
    if (!root) return;
    var banner = document.createElement("div");
    banner.className = "cuddle-hint-sweep-banner";
    banner.setAttribute("aria-hidden", "true");
    banner.textContent = notice.count > 1
      ? notice.count + " Guesser Hints unlocked!"
      : "Guesser Hint unlocked!";
    root.appendChild(banner);
    banner.addEventListener("animationend", function removeBanner() { banner.remove(); });
    // Belt-and-suspenders: a tab switch or throttled rAF can skip the
    // animationend event entirely, which would otherwise leave the banner
    // stuck on screen forever.
    setTimeout(function cleanupBanner() { banner.remove(); }, 2200);
  }

  function enhanceUi() {
    uiQueued = false;
    var root = document.getElementById("cuddleRoot");
    if (!root || !activeGame || !activeGame.state) return;
    var coach = ensureCoach(activeGame);
    enhanceStartingBonusCopy(root);
    renderCoachPanel(activeGame, coach);
    enhanceShop(activeGame, coach);
    enhanceBossChoice(activeGame, coach);
    enhanceUpgradeCopy(activeGame);
    updateGoldenThread(activeGame, coach);
    renderHintSweepBanner(activeGame);
  }

  function queueUi() {
    if (uiQueued) return;
    uiQueued = true;
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(enhanceUi);
    else setTimeout(enhanceUi, 0);
  }

  function installObserver() {
    var root = document.getElementById("cuddleRoot");
    if (!root || observer) {
      queueUi();
      return;
    }
    observer = new MutationObserver(queueUi);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    queueUi();
  }

  document.addEventListener("click", function handleCoachClick(event) {
    var target = event.target instanceof Element ? event.target : null;
    var button = target && target.closest("[data-cuddle-coach-action]");
    if (!button || !activeGame) return;
    event.preventDefault();
    event.stopPropagation();
    var action = button.dataset.cuddleCoachAction;
    var result;
    if (action === "use-compass") result = useGoldenCompass(activeGame);
    else if (action === "reroll-boss") result = rerollBoss(activeGame);
    else return;
    if (!result?.ok) {
      activeGame.state.lastMessage = result.error || "That action is unavailable.";
      save(activeGame);
      requestRender(activeGame);
    }
  }, true);

  window.addEventListener("cuddle:campaign-update", queueUi);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", installObserver);
  else installObserver();

  proto.dismissCoachHintNotice = function dismissCoachHintNotice() {
    var state = this.state;
    if (!state || !state.coachHintNotice) return { ok: false };
    state.coachHintNotice = null;
    save(this);
    return { ok: true };
  };

  proto.dismissCoachMeterNotice = function dismissCoachMeterNotice() {
    var state = this.state;
    if (!state || !state.coachMeterNotice) return { ok: false };
    state.coachMeterNotice = null;
    save(this);
    return { ok: true };
  };

  window.CuddleCoachExpansion = Object.freeze({
    version: VERSION,
    upgrades: UPGRADE_DEFINITIONS.map(function clone(item) { return Object.assign({}, item); }),
    shopItems: SHOP_ITEMS.map(function clone(item) { return Object.assign({}, item); }),
    bossRewards: BOSS_REWARDS.map(function clone(item) { return Object.assign({}, item); }),
    getActiveGame: function getActiveGame() { return activeGame; },
    getPossibleAnswers: function possibleAnswers() { return activeGame ? getPossibleAnswers(activeGame).slice() : []; },
    useGoldenCompass: function useCurrentCompass() { return activeGame ? useGoldenCompass(activeGame) : { ok: false, error: "No Cuddle run is active." }; },
    rerollBoss: function rerollCurrentBoss() { return activeGame ? rerollBoss(activeGame) : { ok: false, error: "No Cuddle run is active." }; },
    meterThreshold: function currentThreshold() { return activeGame ? meterThreshold(ensureCoach(activeGame)) : BASE_METER_THRESHOLD; },
    renderHeartBadge: function renderCurrentHeartBadge(game) {
      var target = game || activeGame;
      return target && target.state ? renderHeartBadge(target) : "";
    },
    renderHintBadge: function renderCurrentHintBadge(game) {
      var target = game || activeGame;
      return target && target.state ? renderHintBadge(target) : "";
    },
    renderSecretsRemaining: function renderCurrentSecretsRemaining(game) {
      var target = game || activeGame;
      return target && target.state ? secretsRemainingInline(target) : "";
    }
  });
}());
