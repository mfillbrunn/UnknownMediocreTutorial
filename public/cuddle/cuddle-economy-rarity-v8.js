(() => {
  "use strict";

  const VERSION = "8.0.3";
  const PATCHED = Symbol.for("cuddle.economy.rarity.v8.patched");
  const CATALOG_PATCHED = Symbol.for("cuddle.economy.rarity.v8.catalog");
  const APPLY_PATCHED = Symbol.for("cuddle.economy.rarity.v8.apply");
  const MONEY_PATTERN = /(?:money|cash|coins?|wallet|balance)/i;
  const CONSONANTS = "BCDFGHJKLMNPQRSTVWXYZ".split("");
  const VOWELS = new Set("AEIOU".split(""));
  const TIERS = Object.freeze({ COMMON: "common", RARE: "rare", EPIC: "epic", LEGENDARY: "legendary" });
  const TIER_ORDER = Object.freeze([TIERS.COMMON, TIERS.RARE, TIERS.EPIC, TIERS.LEGENDARY]);
  // Odds of each tier for a between-round offer (all cards in one offer
  // share a tier), by world (common / rare / epic / legendary):
  //   world 1  70 / 25 /  5 / 0
  //   world 2  55 / 29 / 15 / 1
  //   world 3  45 / 34 / 20 / 1
  // Rarity Lens shifts each up (never a Legendary in world 1); the shop has
  // its own. A boss's pick of three is all Legendary (legendaryChoices
  // below); a Trial pays Rare, a Duel Epic.
  const DEFAULT_WEIGHTS = Object.freeze({ common: 55, rare: 29, epic: 15, legendary: 1 });
  const BOOSTED_WEIGHTS = Object.freeze({ common: 38, rare: 37, epic: 22.5, legendary: 2.5 });
  const WORLD_WEIGHTS = Object.freeze([
    [Object.freeze({ common: 70, rare: 25, epic: 5, legendary: 0 }), Object.freeze({ common: 52, rare: 36, epic: 12, legendary: 0 })],
    [DEFAULT_WEIGHTS, BOOSTED_WEIGHTS],
    [Object.freeze({ common: 45, rare: 34, epic: 20, legendary: 1 }), Object.freeze({ common: 30, rare: 39, epic: 28.5, legendary: 2.5 })]
  ]);
  const SHOP_WEIGHTS = Object.freeze({ common: 45, rare: 35, epic: 20, legendary: 0 });
  const PRICE_RANGES = Object.freeze({
    common: [25, 40],
    rare: [50, 70],
    epic: [75, 100],
    legendary: [100, 150]
  });
  const CHALLENGE_RANGES = Object.freeze({
    1: [10, 20],
    2: [20, 40],
    3: [30, 60]
  });

  const REMOVED_REWARDS = new Set([
    "quest ink",
    "opening insight",
    "quick study",
    "reserve dividend",
    // A Joker every stage is now only the Legendary Joker Cache.
    "wild card",
    // Upgrades are permanent: one-off effects don't belong in the pool.
    "position peek"
  ]);

  const ORDINARY_TIER_BY_NAME = new Map([
    ["second thoughts", TIERS.COMMON],
    ["reward refresh", TIERS.COMMON],
    ["quest value", TIERS.COMMON],
    ["second guess quest", TIERS.COMMON],
    ["quest reroll", TIERS.COMMON],
    ["bigger mulligan", TIERS.COMMON],
    // Pruning Shears took over Cull Letters (once Epic) and is Rare.
    ["pruning shears", TIERS.RARE],
    // Rarity follows points per stage (Opening Verse and Early Finish pay a
    // common-plus amount every stage, so they are Rare; Encore and Double
    // Down pay rarely, so they step down). Vowel Bounty is Common.
    ["opening verse", TIERS.RARE],
    ["wide margins", TIERS.COMMON],
    ["mulligan dividend", TIERS.COMMON],
    ["early finish", TIERS.RARE],
    // Colour Surge (points for greens) pays on nearly every guess: Rare.
    ["colour surge", TIERS.RARE],
    ["color surge", TIERS.RARE],
    ["greyscale", TIERS.COMMON],
    ["grayscale", TIERS.COMMON],
    ["softer cuddle meter", TIERS.COMMON],
    // Offered by cuddle-rebalance-v5.js as a solving aid (it is not in this
    // layer's own catalog -- see REMOVED_REWARDS), so its tier lives here.
    ["reserve dividend", TIERS.COMMON],
    ["echo finder", TIERS.RARE],
    ["treasure hunter", TIERS.COMMON],
    ["haggler", TIERS.RARE],
    ["vowel bounty", TIERS.COMMON],
    // A one-time letter, so Common.
    ["position peek", TIERS.COMMON],
    ["bonus squares", TIERS.COMMON],
    ["money point squares", TIERS.COMMON],
    ["mulligan squares", TIERS.COMMON],

    ["vowel lamp", TIERS.RARE],
    ["pattern lens", TIERS.EPIC],
    ["mistake shield", TIERS.RARE],
    ["bigger hand", TIERS.EPIC],
    ["reward echo", TIERS.RARE],
    ["precise green", TIERS.RARE],
    ["theme sense", TIERS.RARE],
    ["secrets counter", TIERS.RARE],
    ["bigger cuddle", TIERS.RARE],
    ["treasure map", TIERS.RARE],
    ["more squares", TIERS.RARE],
    ["surprise assignment", TIERS.RARE],
    ["encore", TIERS.COMMON],
    ["rainy day fund", TIERS.RARE],
    ["small joker cache", TIERS.RARE],
    ["joker squares", TIERS.RARE],

    // Epic: a clue every stage, or a payout, a little short of Legendary.
    ["yellow guesser hint", TIERS.EPIC],
    ["alphabet compass", TIERS.EPIC],
    ["second cup", TIERS.EPIC],
    ["double mulligans", TIERS.EPIC],
    ["double down", TIERS.RARE],
    ["process of elimination", TIERS.EPIC],
    ["cull letters", TIERS.EPIC],
    ["full hand mulligan", TIERS.EPIC],
    ["quest cadence", TIERS.RARE],
    ["lasting quests", TIERS.EPIC],
    ["oracle squares", TIERS.EPIC],

    ["candidate notebook", TIERS.LEGENDARY],
    ["large joker cache", TIERS.LEGENDARY],
    ["free vowel sweep", TIERS.LEGENDARY],
    ["last light", TIERS.LEGENDARY],
    ["full alphabet compass", TIERS.LEGENDARY],
    ["clear sight", TIERS.LEGENDARY],
    ["deep cull", TIERS.LEGENDARY],
    ["double pick", TIERS.LEGENDARY],
    ["all seeing atlas", TIERS.LEGENDARY],
    ["golden thread", TIERS.LEGENDARY]
  ]);

  const LEGENDARY_BOSS_NAMES = new Set([
    "deep cull",
    "double pick",
    "all seeing atlas",
    "golden thread"
  ]);

  // Legendary between-round picks. The boss-grade rewards below were meant
  // to reach the ordinary offer as Legendary picks through catalog.boss, but
  // that catalog is never filled from the live game, so no Legendary offer
  // could ever be rolled (a tier needs three available rewards) and Joker
  // Cache -- slipped in separately as a solving aid -- was the only
  // Legendary a player ever saw. These are added to the pool directly; a
  // "legendary:<id>" pick is applied through the game's own _applyBossReward
  // (see installLegendaryApply), exactly as a boss clear would.
  function ownedHistoryCount(state, id) {
    const history = Array.isArray(state?.rewardBookHistory) ? state.rewardBookHistory : [];
    return history.filter((entry) => entry && (entry.id === id || entry.rewardId === id)).length;
  }
  function coachOwns(state, id) {
    const owned = state?.cuddleCoachExpansion?.newBossRewardsOwned;
    return Array.isArray(owned) && owned.includes(id);
  }
  function legendaryPick(rewardId, icon, title, description, available) {
    const tier = ORDINARY_TIER_BY_NAME.get(norm(title)) || TIERS.LEGENDARY;
    return {
      id: rewardId,
      key: `legendary:${rewardId}`,
      icon,
      title,
      name: title,
      description,
      kind: "legendary",
      __cuddleV8Tier: tier,
      __cuddleV8LegendaryReward: rewardId,
      available: (state) => Boolean(state) && available(state)
    };
  }
  // Boss rewards that also come up as ordinary between-round picks, each
  // in its own tier (ORDINARY_TIER_BY_NAME). Applied with the game's own
  // _applyBossReward (installLegendaryApply), exactly as a boss clear would.
  const LEGENDARY_PICKS = Object.freeze([
    legendaryPick("doubleMulligans", "🔁", "Double Mulligans", "Permanently doubles every mulligan you get: each stage's starting mulligans and every one you gain along the way.",
      (state) => !(Number(state.upgrades?.doubleMulligans) > 0)),
    legendaryPick("cullRare", "✂️", "Deep Cull", "Remove three rare letters from the deck and from every future answer.",
      (state) => Number(state.megaState?.deepCulls || 0) < 2 && ownedHistoryCount(state, "cullRare") < 2),
    legendaryPick("freeVowelSweep", "🅰️", "Free Vowel Sweep", "Each stage opens with two random vowels tested for free: you learn whether they're in the answer, not where.",
      (state) => Number(state.upgrades?.freeVowelSweep || 0) < 2),
    legendaryPick("biggerMulligans", "✋", "Full Hand Mulligan", "Every mulligan can now replace up to five letters.",
      (state) => Number(state.upgrades?.mulliganSize || 0) < 2),
    legendaryPick("revealGreen", "📍", "Position Peek", "Your next stage opens with one letter of the answer already in its exact place. One time.",
      (state) => !state.pendingPositionPeek),
    legendaryPick("questDoublePick", "✌️", "Double Pick", "Quest reward screens let you choose two options instead of one, for the rest of the run.",
      (state) => !state.upgrades?.questDoublePick),
    legendaryPick("questPersistReward", "⏳", "Lasting Quests", "A quest you don't finish stays open for the rest of the stage, beside the next quest: up to two at once (tap 1 or 2 to see each).",
      (state) => !state.megaState?.questPersistsForRound),
    legendaryPick("secondCup", "☕", "Second Cup", "Once per run, when you would run out of guesses in a boss or a stage with a guess limit, you get one extra guess.",
      (state) => Number(state.cuddleCoachExpansion?.secondCupLevel || (coachOwns(state, "secondCup") ? 1 : 0)) < 2),
    legendaryPick("umtAllThemes", "🔮", "All-Seeing Atlas", "Reveal every available theme at the start of every Cuddle.",
      (state) => !state.cuddleRebalanceV5?.allThemesUnlocked && !coachOwns(state, "umtAllThemes"))
  ]);

  const KNOWN_ORDINARY_NAMES = new Set([
    "second thoughts", "reward refresh", "quest value", "second guess quest", "quest reroll",
    "bigger mulligan", "cull x & y", "pruning shears", "cull letters", "bonus squares", "money point squares",
    "opening verse", "quest ink", "wide margins", "grey matters", "gray matters",
    "bigger hand", "mulligan dividend", "early finish", "colour surge", "color surge",
    "greyscale", "grayscale", "reward echo", "precise green", "wild card",
    "theme sense", "remaining setter box", "guesser hint", "yellow guesser hint",
    "green guesser hint", "softer cuddle meter", "bigger cuddle", "opening insight",
    "quick study", "candidate notebook", "joker cache", "reserve dividend",
    "surprise assignment", "alphabet compass", "vowel lamp", "echo finder", "dead letter",
    "treasure hunter", "pattern lens", "mistake shield", "last light", "haggler"
  ]);

  const KNOWN_BOSS_NAMES = new Set([
    "deep cull", "double mulligans", "full hand mulligan", "richer colours",
    "richer colors", "free vowel sweep", "quest head start", "position peek",
    "false letter scout", "margin note", "boss field notes", "double pick",
    "quest cadence", "lasting quests", "backup plan", "golden compass",
    "second cup", "golden thread", "hand resonance", "clear sight",
    "rarity lens", "all seeing atlas"
  ]);

  const QUEST_REWARD_NAMES = new Set([
    "extra mulligan", "letter count", "silly word",
    "extra letters", "joker", "category whisper"
  ]);

  const SHOP_BASE_NAMES = new Set([
    "amber lens", "pocket joker", "ten letter cull", "five letter cull",
    "regular wordle hands", "boss mulligan kit", "permanent secrets counter",
    "permanent guesser hint"
  ]);

  const catalog = {
    ordinary: new Map(),
    boss: new Map(),
    quest: new Map(),
    originalApply: new Map(),
    shopTemplate: null
  };

  const patchedObjects = new WeakSet();
  const seenContexts = new WeakSet();
  const contextList = new Set();
  // Runtime state objects can be sealed or frozen by the game. Keep v8 data
  // beside those objects instead of adding a property to them.
  const customStateByObject = new WeakMap();
  const adjustedPayoutNodes = new WeakSet();
  const challengeNoticeNodes = new WeakSet();
  let scanTimer = null;
  let tickTimer = null;
  let observer = null;
  let sweepFrame = 0;

  function norm(value) {
    return String(value == null ? "" : value)
      .toLowerCase()
      .replace(/[’']/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  function getName(obj) {
    if (!obj || typeof obj !== "object") return "";
    return String(obj.name ?? obj.title ?? obj.label ?? obj.displayName ?? "");
  }

  function getId(obj) {
    if (!obj || typeof obj !== "object") return "";
    return String(obj.id ?? obj.key ?? obj.rewardId ?? obj.slug ?? getName(obj));
  }

  function setName(obj, value) {
    if (!obj || typeof obj !== "object") return;
    if ("name" in obj || !("title" in obj)) obj.name = value;
    if ("title" in obj) obj.title = value;
    if ("label" in obj && /reward|upgrade|cull|hint|quest/i.test(String(obj.label))) obj.label = value;
  }

  function setDescription(obj, value) {
    if (!obj || typeof obj !== "object") return;
    let wrote = false;
    for (const key of ["description", "desc", "details", "body", "text", "subtitle"]) {
      if (key in obj) {
        obj[key] = value;
        wrote = true;
      }
    }
    if (!wrote) obj.description = value;
  }

  function setId(obj, value) {
    if (!obj || typeof obj !== "object") return;
    if ("id" in obj || !("key" in obj)) obj.id = value;
    if ("key" in obj && typeof obj.key === "string") obj.key = value;
    if ("rewardId" in obj) obj.rewardId = value;
    if ("slug" in obj) obj.slug = value;
  }

  function cloneDefinition(def) {
    const clone = { ...def };
    for (const key of Object.keys(def || {})) {
      const value = def[key];
      if (Array.isArray(value)) clone[key] = value.slice();
      else if (value && typeof value === "object" && !(value instanceof Element)) clone[key] = { ...value };
    }
    return clone;
  }

  function hashString(input) {
    let hash = 2166136261;
    const text = String(input ?? "");
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }

  function seededUnit(seed) {
    let x = (hashString(seed) || 1) >>> 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  }

  function randomInt(min, max, seed = null) {
    const unit = seed == null ? Math.random() : seededUnit(seed);
    return min + Math.floor(unit * (max - min + 1));
  }

  function weightedTier(weights, availableTiers = TIER_ORDER, seed = null) {
    const allowed = availableTiers.filter((tier) => (weights[tier] ?? 0) > 0);
    if (!allowed.length) return TIERS.COMMON;
    const total = allowed.reduce((sum, tier) => sum + Number(weights[tier] || 0), 0);
    let roll = (seed == null ? Math.random() : seededUnit(seed)) * total;
    for (const tier of allowed) {
      roll -= Number(weights[tier] || 0);
      if (roll <= 0) return tier;
    }
    return allowed[allowed.length - 1];
  }

  function shuffle(items, seed = null) {
    const out = items.slice();
    let state = seed == null ? null : hashString(seed);
    const next = () => {
      if (state == null) return Math.random();
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) / 4294967296;
    };
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = Math.floor(next() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  function isObject(value) {
    return Boolean(value) && typeof value === "object";
  }

  // Never instrument JavaScript or DOM built-ins. Version 8.0.1 could discover
  // an Array stored under a name such as `rewards` or the global `Map`
  // constructor and then wrap Array.prototype.filter / Map.prototype methods.
  // The wrapper calls findState(), which itself needs arrays, producing an
  // immediate recursive stack overflow. Keep this deny-list and the native
  // function test at every instrumentation boundary.
  const BUILTIN_PROTOTYPES = new Set([
    Object.prototype,
    Function.prototype,
    Array.prototype,
    Map.prototype,
    Set.prototype,
    WeakMap.prototype,
    WeakSet.prototype,
    Promise.prototype,
    Date.prototype,
    RegExp.prototype,
    Error.prototype,
    Number.prototype,
    String.prototype,
    Boolean.prototype,
    Symbol.prototype,
    typeof BigInt !== "undefined" ? BigInt.prototype : null,
    typeof ArrayBuffer !== "undefined" ? ArrayBuffer.prototype : null,
    typeof DataView !== "undefined" ? DataView.prototype : null,
    typeof Int8Array !== "undefined" ? Int8Array.prototype : null,
    typeof Uint8Array !== "undefined" ? Uint8Array.prototype : null,
    typeof Uint8ClampedArray !== "undefined" ? Uint8ClampedArray.prototype : null,
    typeof Int16Array !== "undefined" ? Int16Array.prototype : null,
    typeof Uint16Array !== "undefined" ? Uint16Array.prototype : null,
    typeof Int32Array !== "undefined" ? Int32Array.prototype : null,
    typeof Uint32Array !== "undefined" ? Uint32Array.prototype : null,
    typeof Float32Array !== "undefined" ? Float32Array.prototype : null,
    typeof Float64Array !== "undefined" ? Float64Array.prototype : null,
    typeof BigInt64Array !== "undefined" ? BigInt64Array.prototype : null,
    typeof BigUint64Array !== "undefined" ? BigUint64Array.prototype : null
  ].filter(Boolean));

  function isNativeFunction(value) {
    if (typeof value !== "function") return false;
    try {
      return /\{\s*\[native code\]\s*\}/.test(Function.prototype.toString.call(value));
    } catch (_) {
      return true;
    }
  }

  function isDomRuntimeObject(value) {
    try {
      if (typeof Node !== "undefined" && value instanceof Node) return true;
      if (typeof Window !== "undefined" && value instanceof Window) return true;
      if (typeof Document !== "undefined" && value instanceof Document) return true;
      if (typeof EventTarget !== "undefined" && value instanceof EventTarget) return true;
    } catch (_) {
      return true;
    }
    return false;
  }

  function isBuiltinRuntimeObject(value) {
    if (!isObject(value)) return false;
    if (Array.isArray(value) || isDomRuntimeObject(value)) return true;
    if (value instanceof Map || value instanceof Set || value instanceof WeakMap || value instanceof WeakSet) return true;
    if (value instanceof Date || value instanceof RegExp || value instanceof Error || value instanceof Promise) return true;
    if (typeof ArrayBuffer !== "undefined") {
      if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return true;
    }
    return false;
  }

  function isSafePrototype(proto) {
    return Boolean(proto) && !BUILTIN_PROTOTYPES.has(proto) && !isDomRuntimeObject(proto);
  }

  function isPatchableValue(value) {
    if (typeof value === "function") return !isNativeFunction(value);
    return isObject(value) && !isBuiltinRuntimeObject(value);
  }

  function safeOwnEntries(value) {
    if (!isObject(value)) return [];
    try {
      return Object.entries(value);
    } catch (_) {
      return [];
    }
  }

  function shallowObjects(root, maxDepth = 2) {
    const out = [];
    const queue = [{ value: root, depth: 0 }];
    const seen = new WeakSet();
    while (queue.length) {
      const { value, depth } = queue.shift();
      // Arrays (and Maps/Sets/Dates/RegExps/DOM nodes -- see
      // isBuiltinRuntimeObject) can never usefully match stateScore's
      // "does this look like {money, mulligans, guesses, ...}" heuristic
      // -- Object.entries() on an array yields one entry per INDEX, all
      // digit-string keys that no pattern there tests true for -- so
      // skip them entirely rather than paying to enumerate them (let
      // alone score them). A word list with a few thousand entries (e.g.
      // the pool Head Start draws from) reachable from a scanned context
      // turned Object.entries() on it into a multi-hundred-millisecond
      // stall on its own, repeated for every context this runs against
      // -- and this runs on every page-wide DOM mutation while any
      // Cuddle reward/toast/summary screen is open. This does mean a
      // plain object sitting AT an array index (state.history entries,
      // say) is no longer reachable through the array the way it used to
      // be, but stateScore never had a reason to prefer one of those over
      // the real state object it's actually looking for, which always
      // scores far higher on its own many matching keys.
      if (!isObject(value) || seen.has(value) || isBuiltinRuntimeObject(value)) continue;
      seen.add(value);
      out.push(value);
      if (depth >= maxDepth) continue;
      for (const [, child] of safeOwnEntries(value)) {
        if (isObject(child) && !isBuiltinRuntimeObject(child)) {
          queue.push({ value: child, depth: depth + 1 });
        }
      }
    }
    return out;
  }

  // How a single property name contributes to stateScore, as a bit set:
  // 1 = counts toward the score, 2 = money, 4 = mulligan, 8 = guess.
  //
  // stateScore walks every own key of every candidate object, and the
  // page-wide observer below drives it thousands of times a session over
  // the same handful of property names -- norm() (two regex replaces and
  // a lowercase) plus six regex tests per key was, measured over a
  // scripted round, the single most expensive thing running on the page.
  // The classification depends on nothing but the key string, so it is
  // computed once per distinct name and reused.
  const KEY_FLAG_CACHE = new Map();
  const KEY_FLAG_CACHE_LIMIT = 4096;

  function keyFlags(rawKey) {
    const cached = KEY_FLAG_CACHE.get(rawKey);
    if (cached !== undefined) return cached;

    const key = norm(rawKey);
    let flags = 0;
    if (/money|mulligan|guess|hand|deck|upgrade|reward|quest|difficulty|secret|answer|stage|round|map/.test(key)) flags |= 1;
    if (/money|cash|balance/.test(key)) flags |= 2;
    if (/mulligan/.test(key)) flags |= 4;
    if (/guess|history/.test(key)) flags |= 8;

    // Property names are normally a small fixed set, but nothing stops a
    // scanned object from carrying generated keys -- cap the cache rather
    // than let it grow without bound for the life of the tab.
    if (KEY_FLAG_CACHE.size >= KEY_FLAG_CACHE_LIMIT) KEY_FLAG_CACHE.clear();
    KEY_FLAG_CACHE.set(rawKey, flags);
    return flags;
  }

  function stateScore(value) {
    if (!isObject(value)) return -1;
    let score = 0;
    let hasMoney = false;
    let hasMulligan = false;
    let hasGuess = false;
    const rawKeys = Object.keys(value);
    for (let index = 0; index < rawKeys.length; index += 1) {
      const flags = keyFlags(rawKeys[index]);
      if (flags & 1) score += 1;
      if (flags & 2) hasMoney = true;
      if (flags & 4) hasMulligan = true;
      if (flags & 8) hasGuess = true;
    }
    if (hasMoney) score += 2;
    if (hasMulligan) score += 2;
    if (hasGuess) score += 2;
    return score;
  }

  // Which object is a context's state hardly ever changes, but finding it
  // means scanning the context two levels deep -- and every wrapped game
  // method asks, many times per render. So the answer is remembered per
  // context: until its .state is swapped for another object (a reload, a
  // new run), or for a quarter second when it has no .state of its own.
  const foundStates = new WeakMap();
  // Long enough that the 0.5s tick and a burst of wrapped calls after a
  // tap reuse one scan; a state that moves is still found within seconds.
  const FOUND_STATE_MS = 2000;

  function findState(context, args = []) {
    // A Cuddle game: its own state, no scan. (The real state outscores
    // anything reachable from the game or its arguments anyway, and this
    // is asked by every wrapped method on every tap.)
    const Game = window.CuddleEngine && window.CuddleEngine.CuddleGame;
    if (Game && context instanceof Game) {
      let own;
      try { own = context.state; } catch (_) { own = undefined; }
      if (isObject(own)) return own;
    }
    let plainArgs = true;
    if (Array.isArray(args)) {
      for (let index = 0; index < args.length; index += 1) {
        if (isObject(args[index])) { plainArgs = false; break; }
      }
    }
    if (plainArgs && isObject(context)) {
      const cached = foundStates.get(context);
      let holder;
      try { holder = context.state; } catch (_) { holder = undefined; }
      if (cached && (holder !== undefined ? cached.holder === holder : Date.now() - cached.at < FOUND_STATE_MS)) return cached.state;
      const state = scanForState(context, args);
      foundStates.set(context, { state, holder, at: Date.now() });
      return state;
    }
    return scanForState(context, args);
  }

  function scanForState(context, args = []) {
    // Deliberately avoid Array.prototype.filter/map/sort here. This function is
    // called by every wrapper and therefore must not depend on methods that a
    // faulty or third-party monkey patch could route back into the wrapper.
    const roots = [];
    if (isObject(context)) roots[roots.length] = context;
    if (Array.isArray(args)) {
      for (let index = 0; index < args.length; index += 1) {
        if (isObject(args[index])) roots[roots.length] = args[index];
      }
    }
    let best = null;
    let bestScore = -1;
    for (let rootIndex = 0; rootIndex < roots.length; rootIndex += 1) {
      const objects = shallowObjects(roots[rootIndex], 2);
      for (let objectIndex = 0; objectIndex < objects.length; objectIndex += 1) {
        const object = objects[objectIndex];
        const score = stateScore(object);
        if (score > bestScore) {
          best = object;
          bestScore = score;
        }
      }
    }
    return bestScore >= 3 ? best : (isObject(context) ? context : null);
  }

  // Seeds for rolls: the run's shared seed (cuddle-seed.js) when it has
  // one. runKey stays the run's own id -- it also names saved data.
  function seedKey(state) {
    return state && state.runSeed ? `seed:${state.runSeed}` : runKey(state);
  }

  function runKey(state) {
    if (!state) return "default";
    const values = [
      state.runId, state.seed, state.runSeed, state.campaignId, state.startedAt,
      state.createdAt, state.id
    ].filter((value) => value != null && value !== "");
    return values.length ? String(values[0]) : "default";
  }

  function attachedCustomState(state) {
    try {
      if (!Object.prototype.hasOwnProperty.call(state, "__cuddleEconomyV8")) return null;
      const value = state.__cuddleEconomyV8;
      return value && typeof value === "object" ? value : null;
    } catch (_) {
      return null;
    }
  }

  function mutableCustomCopy(value) {
    if (!value || typeof value !== "object") return {};
    // The data is intentionally JSON-shaped. A JSON clone also thaws records
    // restored from a deeply frozen legacy property.
    try {
      const copy = JSON.parse(JSON.stringify(value));
      if (copy && typeof copy === "object") return copy;
    } catch (_) {
      // Fall through to a guarded shallow copy.
    }
    const copy = {};
    for (const [key, child] of safeOwnEntries(value)) {
      try {
        if (Array.isArray(child)) copy[key] = child.slice();
        else if (child && typeof child === "object") copy[key] = { ...child };
        else copy[key] = child;
      } catch (_) {
        // Ignore an individual hostile getter rather than disabling the addon.
      }
    }
    return copy;
  }

  function customState(state) {
    if (!isObject(state)) return null;
    let data = customStateByObject.get(state);
    if (!data) {
      let restored = null;
      try {
        restored = JSON.parse(localStorage.getItem(`cuddle-economy-v8:${runKey(state)}`) || "null");
      } catch (_) {
        restored = null;
      }
      // Migrate data created by 8.0.0-8.0.2 when that property exists, but do
      // not define or rewrite it. Some live Cuddle objects are non-extensible.
      data = mutableCustomCopy(attachedCustomState(state) || restored || {});
      customStateByObject.set(state, data);
    }
    data.version = VERSION;
    data.upgrades ||= {};
    data.pouch ||= {};
    data.stage ||= {};
    data.flags ||= {};
    data.shop ||= {};
    return data;
  }

  function saveCustom(state) {
    if (!isObject(state)) return;
    const data = customStateByObject.get(state) || attachedCustomState(state);
    if (!data) return;
    try {
      localStorage.setItem(`cuddle-economy-v8:${runKey(state)}`, JSON.stringify(data));
    } catch (_) {
      // A full or disabled localStorage must not interrupt gameplay.
    }
  }

  function findNumberSlots(root, predicate, maxDepth = 3) {
    const found = [];
    const queue = [{ value: root, depth: 0 }];
    const seen = new WeakSet();
    while (queue.length) {
      const { value, depth } = queue.shift();
      if (!isObject(value) || seen.has(value)) continue;
      seen.add(value);
      for (const [key, child] of safeOwnEntries(value)) {
        if (typeof child === "number" && Number.isFinite(child) && predicate(norm(key), child, value)) {
          found.push({ owner: value, key, value: child });
        }
        if (depth < maxDepth && isObject(child) && !(child instanceof Node)) {
          queue.push({ value: child, depth: depth + 1 });
        }
      }
    }
    return found;
  }

  function firstNumber(root, predicates, fallback = 0) {
    for (const predicate of predicates) {
      const slots = findNumberSlots(root, (key, value) => predicate(key, value), 3);
      if (slots.length) return slots[0].value;
    }
    return fallback;
  }

  function setMatchingNumbers(root, predicate, valueOrFn, maxDepth = 3) {
    let changed = 0;
    for (const slot of findNumberSlots(root, predicate, maxDepth)) {
      const next = typeof valueOrFn === "function" ? valueOrFn(slot.value, slot.key, slot.owner) : valueOrFn;
      if (Number.isFinite(next) && slot.owner[slot.key] !== next) {
        try {
          slot.owner[slot.key] = next;
          changed += 1;
        } catch (_) {
          // Ignore read-only configuration objects.
        }
      }
    }
    return changed;
  }

  function findArray(root, keyPattern, maxDepth = 3) {
    const queue = [{ value: root, depth: 0 }];
    const seen = new WeakSet();
    while (queue.length) {
      const { value, depth } = queue.shift();
      if (!isObject(value) || seen.has(value)) continue;
      seen.add(value);
      for (const [key, child] of safeOwnEntries(value)) {
        if (Array.isArray(child) && keyPattern.test(norm(key))) return child;
        if (depth < maxDepth && isObject(child) && !(child instanceof Node)) {
          queue.push({ value: child, depth: depth + 1 });
        }
      }
    }
    return null;
  }

  function moneySlot(state) {
    const slots = findNumberSlots(state, (key) => MONEY_PATTERN.test(key), 3)
      .filter((slot) => !/reward|value|bonus|cost|price|earned|totalearned/.test(norm(slot.key)));
    return slots[0] || null;
  }

  function addMoney(state, amount) {
    if (!Number.isFinite(amount) || amount === 0) return false;
    const slot = moneySlot(state);
    if (slot) {
      slot.owner[slot.key] = Math.max(0, Number(slot.owner[slot.key] || 0) + amount);
      dispatch("cuddle:money-changed", { amount, total: slot.owner[slot.key], source: "economy-v8" });
      return true;
    }
    return false;
  }

  function spendMoney(state, amount) {
    const slot = moneySlot(state);
    if (!slot || slot.owner[slot.key] < amount) return false;
    slot.owner[slot.key] -= amount;
    dispatch("cuddle:money-changed", { amount: -amount, total: slot.owner[slot.key], source: "economy-v8" });
    return true;
  }

  function dispatch(name, detail = {}) {
    try {
      window.dispatchEvent(new CustomEvent(name, { detail }));
      document.dispatchEvent(new CustomEvent(name, { detail }));
    } catch (_) {
      // CustomEvent may be unavailable in very early startup.
    }
  }

  function callCandidateMethod(context, patterns, args = []) {
    const roots = [context, ...shallowObjects(context, 2)].filter(isObject);
    const tested = new Set();
    for (const root of roots) {
      const proto = Object.getPrototypeOf(root);
      for (const holder of [root, proto].filter(Boolean)) {
        let names = [];
        try { names = Object.getOwnPropertyNames(holder); } catch (_) { names = []; }
        for (const name of names) {
          if (tested.has(`${name}:${holder.constructor?.name || ""}`)) continue;
          tested.add(`${name}:${holder.constructor?.name || ""}`);
          if (!patterns.some((pattern) => pattern.test(norm(name)))) continue;
          let fn;
          try { fn = root[name]; } catch (_) { fn = null; }
          if (typeof fn !== "function") continue;
          try {
            return { called: true, value: fn.apply(root, args), name };
          } catch (_) {
            // Continue to a compatible method signature.
          }
        }
      }
    }
    return { called: false, value: undefined, name: "" };
  }

  function currentDifficulty(state) {
    const values = [];
    for (const object of shallowObjects(state, 2)) {
      for (const [key, value] of safeOwnEntries(object)) {
        if (/difficulty|mode/.test(norm(key)) && typeof value === "string") values.push(norm(value));
      }
    }
    const text = values.join(" ");
    if (/easy/.test(text)) return "easy";
    if (/hard/.test(text)) return "hard";
    return "medium";
  }

  function currentNode(state) {
    const likelyKeys = ["currentNode", "activeNode", "selectedNode", "stageNode", "currentStage", "encounter"];
    for (const object of shallowObjects(state, 2)) {
      for (const key of likelyKeys) {
        if (isObject(object[key])) return object[key];
      }
    }
    return null;
  }

  function nodeType(node) {
    if (!node) return "";
    return norm(node.type ?? node.stageType ?? node.kind ?? node.nodeType ?? node.mode ?? node.name ?? node.title);
  }

  function isBossNode(node) {
    return /boss|final/.test(nodeType(node));
  }

  function isDuelNode(node) {
    return /duel|race/.test(nodeType(node));
  }

  function isChallengeNode(node) {
    return /challenge|tally|fog|haze|lie|lock|sprint|vowel|clean|quick/.test(nodeType(node));
  }

  function isWordStage(node) {
    const type = nodeType(node);
    if (!type) return true;
    return !/event|shop|upgrade|mystery|duel|boss|map/.test(type);
  }

  // guessHistory and maxRows search the whole state three levels deep, and
  // the tick asks four times a second: what they find barely changes, so
  // each answer is kept for a second per state.
  const historyFound = new WeakMap();
  const rowsFound = new WeakMap();
  const FOUND_MS = 1000;

  function guessHistory(state) {
    if (!isObject(state)) return searchGuessHistory(state);
    const cached = historyFound.get(state);
    if (cached && Date.now() - cached.at < FOUND_MS) return cached.value;
    const value = searchGuessHistory(state);
    historyFound.set(state, { value, at: Date.now() });
    return value;
  }

  function searchGuessHistory(state) {
    const arrays = [];
    for (const object of shallowObjects(state, 3)) {
      for (const [key, value] of safeOwnEntries(object)) {
        if (Array.isArray(value) && /guess|history|submitted|rows/.test(norm(key))) arrays.push(value);
      }
    }
    arrays.sort((a, b) => b.length - a.length);
    return arrays.find((array) => array.every((item) => typeof item === "string" || isObject(item))) || [];
  }

  function guessCount(state) {
    // The engine's own history, when there is one: an empty history (the
    // map, a stage's start) used to fall through to two scans of the whole
    // state on every tick.
    if (isObject(state) && Array.isArray(state.history)) return state.history.length;
    const history = guessHistory(state);
    if (history.length) return history.length;
    return firstNumber(state, [
      (key) => /guesscount|guessesmade|turncount|turnindex/.test(key),
      (key) => /currentguess|currentturn/.test(key)
    ], 0);
  }

  function maxRows(state) {
    if (!isObject(state)) return searchMaxRows(state);
    const cached = rowsFound.get(state);
    if (cached && Date.now() - cached.at < FOUND_MS) return cached.value;
    const value = searchMaxRows(state);
    rowsFound.set(state, { value, at: Date.now() });
    return value;
  }

  function searchMaxRows(state) {
    return firstNumber(state, [
      (key) => /maxguesses|guesslimit|totalrows|rowlimit|allowedguesses/.test(key),
      (key) => /guesses|rows/.test(key)
    ], 6);
  }

  function remainingMulligans(state) {
    return firstNumber(state, [
      (key) => /remainingmulligan|mulligansleft|currentmulligan/.test(key),
      (key) => /^mulligans?$/.test(key)
    ], 0);
  }

  function stageIdentity(state) {
    const node = currentNode(state);
    const pieces = [
      node?.id, node?.key, node?.row, node?.column, node?.index,
      state.stageId, state.roundId, state.currentStageIndex, state.currentRound,
      state.stageNumber, state.roundNumber
    ].filter((value) => value != null && value !== "");
    if (pieces.length) return pieces.join(":");
    // The engine's stage: its word and round number, read straight off the
    // state (scanning for the word and the row limit four times a second
    // was most of this module's cost on a phone).
    if (typeof state.secret === "string" && state.secret) {
      return `${seedKey(state)}:${String(state.secret).toUpperCase()}:r${Number(state.round) || 0}`;
    }
    return `${seedKey(state)}:${nodeType(node)}:${answerWord(state)}:${maxRows(state)}`;
  }

  // A stage begun under the old identity (seed:type:WORD:rows) is the same
  // stage under the new one: renamed, not started again.
  function sameStageRenamed(previous, id) {
    if (typeof previous !== "string" || /:r\d+$/.test(previous)) return false;
    const word = id.split(":").slice(-2, -1)[0];
    return Boolean(word) && previous.indexOf(`:${word}:`) !== -1 && previous.indexOf(id.split(":").slice(0, -2).join(":") + ":") === 0;
  }

  function routeRows(state) {
    const candidates = [];
    for (const object of shallowObjects(state, 4)) {
      for (const [key, value] of safeOwnEntries(object)) {
        if (!Array.isArray(value) || value.length < 2) continue;
        if (!/map|route|rows|path|nodes|layout/.test(norm(key))) continue;
        if (value.every((row) => Array.isArray(row))) candidates.push(value);
        else if (value.every((item) => isObject(item)) && value.some((item) => "row" in item || "type" in item)) {
          const groups = new Map();
          for (const item of value) {
            const row = Number(item.row ?? item.rowIndex ?? 0);
            if (!groups.has(row)) groups.set(row, []);
            groups.get(row).push(item);
          }
          candidates.push([...groups.keys()].sort((a, b) => a - b).map((key2) => groups.get(key2)));
        }
      }
    }
    candidates.sort((a, b) => b.length - a.length);
    return candidates[0] || null;
  }

  function worldForNode(rows, targetRow) {
    let bosses = 0;
    for (let index = 0; index < targetRow; index += 1) {
      const row = rows[index] || [];
      if (row.some((node) => isBossNode(node))) bosses += 1;
    }
    return Math.max(1, Math.min(3, bosses + 1));
  }

  function challengeReward(node, world, rowIndex = 0, columnIndex = 0, state = null) {
    const [min, max] = CHALLENGE_RANGES[world] || CHALLENGE_RANGES[1];
    const seed = `${seedKey(state)}:${rowIndex}:${columnIndex}:${getId(node)}:${getName(node)}:challenge`;
    return randomInt(min, max, seed);
  }

  function setNodeType(node, type) {
    if (!isObject(node)) return;
    const labels = {
      normal: { name: "Cuddle", description: "Solve one standard stage.", icon: "stage-classic-v6.svg" },
      themed: { name: "Themed Cuddle", description: "Solve one stage with world-based theme information.", icon: "stage-theme.svg" },
      challenge: { name: "Challenge Cuddle", description: "Solve one stage with a challenge modifier.", icon: "challenge-pocket-tally.svg" }
    };
    const aliases = {
      normal: "normal",
      classic: "normal",
      wordle: "normal",
      theme: "themed",
      themed: "themed",
      challenge: "challenge"
    };
    const canonical = aliases[type] || type;
    for (const key of ["type", "stageType", "kind", "nodeType", "mode"]) {
      if (key in node) node[key] = canonical;
    }
    if (!("type" in node)) node.type = canonical;
    const label = labels[canonical];
    if (label) {
      if ("name" in node) node.name = label.name;
      if ("title" in node) node.title = label.name;
      if ("label" in node) node.label = label.name;
      if ("description" in node) node.description = label.description;
      if ("desc" in node) node.desc = label.description;
      for (const key of ["icon", "iconPath", "iconSrc"]) {
        if (key in node) node[key] = `cuddle/icons/${label.icon}`;
      }
    }
  }

  function canonicalOpeningType(node) {
    const type = nodeType(node);
    if (/theme|book/.test(type)) return "themed";
    if (/challenge|tally|fog|haze|lie|lock|sprint|vowel|clean|quick/.test(type)) return "challenge";
    if (/event/.test(type)) return "event";
    if (/normal|classic|wordle/.test(type)) return "normal";
    return type;
  }

  function patchRoute(state) {
    const rows = routeRows(state);
    if (!rows) return;

    // Opening row: exactly two distinct choices from normal, themed, and challenge.
    const openingIndex = rows.findIndex((row) => Array.isArray(row) && row.length >= 2 && !row.some(isBossNode));
    if (openingIndex >= 0) {
      const row = rows[openingIndex];
      const used = new Set();
      const permitted = ["normal", "themed", "challenge"];
      for (let column = 0; column < Math.min(2, row.length); column += 1) {
        let type = canonicalOpeningType(row[column]);
        if (!permitted.includes(type) || used.has(type)) {
          type = permitted.find((candidate) => !used.has(candidate)) || "normal";
          setNodeType(row[column], type);
        }
        used.add(type);
      }
      if (row.length > 2 && !row.some((node) => node?.completed || node?.visited || node?.entered)) {
        row.splice(2);
      }
    }

    // World-based challenge payouts and one consistent themed icon.
    rows.forEach((row, rowIndex) => {
      row.forEach((node, columnIndex) => {
        if (!isObject(node)) return;
        const type = nodeType(node);
        if (/theme|book/.test(type)) {
          for (const key of ["icon", "iconPath", "iconSrc"]) {
            if (key in node) node[key] = "cuddle/icons/stage-theme.svg";
          }
        }
        if (!isChallengeNode(node)) return;
        const world = worldForNode(rows, rowIndex);
        const amount = challengeReward(node, world, rowIndex, columnIndex, state);
        node.world = world;
        node.challengeWorld = world;
        for (const key of ["reward", "cashReward", "moneyReward", "bonusMoney", "challengeReward", "payout"]) {
          if (key in node || key === "challengeReward") node[key] = amount;
        }
        for (const key of ["description", "desc", "details", "subtitle"]) {
          if (typeof node[key] === "string") {
            let text = node[key]
              .replace(/world\s*[123]/ig, `World ${world}`)
              .replace(/\+?\$\s*\d+/g, `+$${amount}`);
            if (!/\$\s*\d+/.test(text)) text += ` Win for +$${amount}.`;
            node[key] = text;
          }
        }
      });
    });
  }

  function rememberOriginal(def) {
    const key = norm(getName(def));
    if (!key || catalog.originalApply.has(key)) return;
    for (const prop of ["apply", "activate", "onSelect", "onChoose", "onClaim", "grant", "effect"]) {
      if (typeof def[prop] === "function") {
        catalog.originalApply.set(key, { prop, fn: def[prop] });
        return;
      }
    }
  }

  function contextFromApply(thisArg, args) {
    const direct = [thisArg, ...args].find((item) => isObject(item) && stateScore(item) >= 3);
    if (direct) return direct;
    return contextList.values().next().value || thisArg;
  }

  function addUpgradeStack(state, key, amount = 1) {
    const data = customState(state);
    if (!data) return 0;
    data.upgrades[key] = Math.max(0, Number(data.upgrades[key] || 0) + amount);
    saveCustom(state);
    return data.upgrades[key];
  }

  function upgradeStack(state, key) {
    const data = customState(state);
    return Number(data?.upgrades?.[key] || 0);
  }

  function hasNamedUpgrade(state, names) {
    const wanted = names.map(norm);
    const data = customState(state);
    if (wanted.some((name) => Number(data?.upgrades?.[name] || 0) > 0)) return true;
    for (const object of shallowObjects(state, 3)) {
      for (const [key, value] of safeOwnEntries(object)) {
        if (!/upgrade|reward|relic|power/.test(norm(key))) continue;
        const texts = Array.isArray(value) ? value : [value];
        for (const item of texts) {
          const text = norm(isObject(item) ? `${getName(item)} ${getId(item)}` : item);
          if (wanted.some((name) => text.includes(name))) return true;
        }
      }
    }
    return false;
  }

  function setMaxStack(def, value) {
    for (const key of ["max", "maxStacks", "stackLimit", "limit", "maxLevel", "levels"]) {
      if (key in def || key === "maxStacks") def[key] = value;
    }
  }

  function setTier(def, tier) {
    def.rarity = tier;
    def.tier = tier;
    def.rewardTier = tier;
    def.__cuddleV8Tier = tier;
  }

  function currentHandSize(state) {
    return firstNumber(state, [
      (key) => /handsize|maxhand|tilelimit/.test(key)
    ], 5);
  }

  function currentMulliganSize(state) {
    return firstNumber(state, [
      (key) => /mulligan.*(?:size|count|tiles)|tiles.*mulligan/.test(key)
    ], 3);
  }

  function setMulliganSize(state, value) {
    const changed = setMatchingNumbers(state, (key) => /mulligan.*(?:size|count|tiles)|tiles.*mulligan/.test(key), value, 3);
    const data = customState(state);
    if (data) data.flags.mulliganSize = value;
    return changed;
  }

  function addHandSize(state, amount, temporary = false) {
    const slots = findNumberSlots(state, (key) => /handsize|maxhand|tilelimit/.test(key), 3);
    for (const slot of slots) slot.owner[slot.key] = Math.max(1, slot.owner[slot.key] + amount);
    const data = customState(state);
    if (data && !temporary) data.flags.permanentHandBonus = Number(data.flags.permanentHandBonus || 0) + amount;
    return slots.length > 0;
  }

  function addMulligans(state, amount) {
    const slots = findNumberSlots(state, (key) => /remainingmulligan|mulligansleft|^mulligans?$|currentmulligan/.test(key), 3);
    for (const slot of slots) slot.owner[slot.key] = Math.max(0, slot.owner[slot.key] + amount);
    dispatch("cuddle:mulligans-changed", { amount, source: "economy-v8" });
    return slots.length > 0;
  }

  function addMaxMulligans(state, amount) {
    const slots = findNumberSlots(state, (key) => /maxmulligan|mulliganlimit|basemulligan|mulligansper/.test(key), 3);
    for (const slot of slots) slot.owner[slot.key] = Math.max(0, slot.owner[slot.key] + amount);
    addMulligans(state, amount);
    const data = customState(state);
    if (data) data.flags.permanentMulliganBonus = Number(data.flags.permanentMulliganBonus || 0) + amount;
    return true;
  }

  function addJokers(state, amount) {
    const slots = findNumberSlots(state, (key) => /joker/.test(key) && !/value|price|cost/.test(key), 3);
    if (slots.length) {
      slots[0].owner[slots[0].key] = Math.max(0, slots[0].owner[slots[0].key] + amount);
      dispatch("cuddle:jokers-changed", { amount, source: "economy-v8" });
      return true;
    }
    const data = customState(state);
    if (data) data.stage.pendingJokers = Number(data.stage.pendingJokers || 0) + amount;
    return false;
  }

  function answerWord(state) {
    for (const object of shallowObjects(state, 3)) {
      for (const [key, value] of safeOwnEntries(object)) {
        if (/secret|answer|solution|targetword/.test(norm(key)) && typeof value === "string" && /^[a-z]{5}$/i.test(value)) {
          return value.toUpperCase();
        }
      }
    }
    return "";
  }

  function knownLetters(state) {
    const known = new Set();
    const arrays = [];
    for (const object of shallowObjects(state, 3)) {
      for (const [key, value] of safeOwnEntries(object)) {
        if (/known|learned|infinite|unlocked/.test(norm(key)) && Array.isArray(value)) arrays.push(value);
      }
    }
    for (const array of arrays) {
      for (const item of array) {
        const letter = String(isObject(item) ? item.letter ?? item.value ?? "" : item).toUpperCase();
        if (/^[A-Z]$/.test(letter)) known.add(letter);
      }
    }
    for (const vowel of VOWELS) known.add(vowel);
    return known;
  }

  function handLetters(state) {
    const arrays = [];
    for (const object of shallowObjects(state, 3)) {
      for (const [key, value] of safeOwnEntries(object)) {
        if (/hand|rack|tiles/.test(norm(key)) && Array.isArray(value)) arrays.push(value);
      }
    }
    const best = arrays.sort((a, b) => b.length - a.length)[0] || [];
    return best.map((item) => String(isObject(item) ? item.letter ?? item.value ?? item.char ?? "" : item).toUpperCase())
      .filter((letter) => /^[A-Z]$/.test(letter));
  }

  function canBuildWithHand(word, state) {
    const infinite = knownLetters(state);
    const finite = handLetters(state).slice();
    for (const letter of String(word || "").toUpperCase()) {
      if (infinite.has(letter)) continue;
      const index = finite.indexOf(letter);
      if (index < 0) return false;
      finite.splice(index, 1);
    }
    return true;
  }

  function markKeyboardLetter(letter, status = "absent") {
    const upper = String(letter || "").toUpperCase();
    if (!/^[A-Z]$/.test(upper)) return;
    const selectors = [
      `[data-key="${upper}"]`, `[data-letter="${upper}"]`,
      `[data-key="${upper.toLowerCase()}"]`, `[data-letter="${upper.toLowerCase()}"]`
    ];
    for (const element of document.querySelectorAll(selectors.join(","))) {
      element.classList.add(status, `is-${status}`, `cuddle-${status}`);
      element.dataset.status = status;
    }
  }

  function grantYellowHint(state, context) {
    const result = callCandidateMethod(context, [
      /grant.*yellow/, /reveal.*present/, /present.*hint/, /yellow.*hint/, /margin.*note/, /amber.*lens/
    ]);
    if (result.called) return true;
    const answer = answerWord(state);
    if (!answer) return false;
    const historyText = JSON.stringify(guessHistory(state)).toUpperCase();
    const candidates = [...new Set(answer)].filter((letter) => !historyText.includes(letter));
    const letter = candidates[0] || answer[0];
    markKeyboardLetter(letter, "present");
    const data = customState(state);
    data.stage.yellowHints ||= [];
    if (!data.stage.yellowHints.includes(letter)) data.stage.yellowHints.push(letter);
    dispatch("cuddle:hint", { color: "yellow", letter, source: "economy-v8" });
    return true;
  }

  function grantGreenHint(state, context) {
    const result = callCandidateMethod(context, [
      /grant.*green/, /reveal.*exact/, /exact.*hint/, /green.*hint/, /position.*hint/, /position.*peek/
    ]);
    if (result.called) return true;
    const answer = answerWord(state);
    if (!answer) return false;
    const index = randomInt(0, answer.length - 1, `${stageIdentity(state)}:green:${guessCount(state)}`);
    const letter = answer[index];
    const data = customState(state);
    data.stage.greenHints ||= [];
    if (!data.stage.greenHints.some((item) => item.index === index)) data.stage.greenHints.push({ index, letter });
    markKeyboardLetter(letter, "correct");
    dispatch("cuddle:hint", { color: "green", letter, index, source: "economy-v8" });
    return true;
  }

  function markOneIncorrectLetter(state) {
    const answer = answerWord(state);
    if (!answer) return false;
    const data = customState(state);
    data.stage.falseLetters ||= [];
    const used = new Set(data.stage.falseLetters);
    const candidates = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").filter((letter) => !answer.includes(letter) && !used.has(letter));
    if (!candidates.length) return false;
    const letter = candidates[randomInt(0, candidates.length - 1, `${stageIdentity(state)}:${guessCount(state)}:false`)];
    data.stage.falseLetters.push(letter);
    markKeyboardLetter(letter, "absent");
    dispatch("cuddle:false-letter", { letter, source: "economy-v8" });
    return true;
  }

  function temporaryCullSlots(state) {
    const slots = [];
    for (const object of shallowObjects(state, 3)) {
      for (const [key, value] of safeOwnEntries(object)) {
        if (!/temporary|disabled|blocked|unavailable|removed|culled|excluded|banned/.test(norm(key))) continue;
        if (Array.isArray(value) || value instanceof Set) slots.push({ owner: object, key, value });
      }
    }
    return slots;
  }

  function restoreTemporaryCulls(state) {
    const data = customState(state);
    const record = data?.stage?.temporaryCullRecord;
    if (!record || !Array.isArray(record.letters)) return;
    for (const slot of temporaryCullSlots(state)) {
      if (Array.isArray(slot.value)) {
        for (const letter of record.letters) {
          let index;
          while ((index = slot.value.indexOf(letter)) >= 0) slot.value.splice(index, 1);
        }
      } else if (slot.value instanceof Set) {
        for (const letter of record.letters) slot.value.delete(letter);
      }
    }
  }

  function cullLetters(state, context, count, temporaryStages = 0) {
    const answer = answerWord(state);
    const existing = new Set();
    const data = customState(state);
    data.flags.culledLetters ||= [];
    for (const letter of data.flags.culledLetters) existing.add(letter);
    const candidates = CONSONANTS.filter((letter) => !existing.has(letter) && !answer.includes(letter));
    const selected = shuffle(candidates, `${stageIdentity(state)}:cull:${count}:${data.flags.culledLetters.length}`).slice(0, count);
    if (!selected.length) return [];

    let method = { called: false };
    if (temporaryStages <= 0) {
      method = callCandidateMethod(context, [
        /cull.*letter/, /remove.*letter/, /apply.*cull/, /exclude.*letter/
      ], [selected]);
    }
    if (!method.called) {
      const slots = temporaryStages > 0 ? temporaryCullSlots(state) : shallowObjects(state, 3).flatMap((object) =>
        safeOwnEntries(object)
          .filter(([key, value]) => /culled|removed|excluded|banned/.test(norm(key)) && (Array.isArray(value) || value instanceof Set))
          .map(([key, value]) => ({ owner: object, key, value }))
      );
      for (const slot of slots) {
        if (Array.isArray(slot.value)) {
          for (const letter of selected) if (!slot.value.includes(letter)) slot.value.push(letter);
        } else if (slot.value instanceof Set) {
          for (const letter of selected) slot.value.add(letter);
        }
      }
    }
    if (temporaryStages > 0) {
      data.stage.temporaryCullRecord = { letters: selected, stagesLeft: temporaryStages };
    } else {
      for (const letter of selected) if (!data.flags.culledLetters.includes(letter)) data.flags.culledLetters.push(letter);
    }
    dispatch("cuddle:letters-culled", { letters: selected, source: "economy-v8" });
    saveCustom(state);
    return selected;
  }

  function addQuest(state, context) {
    const result = callCandidateMethod(context, [
      /add.*quest/, /generate.*quest/, /assign.*quest/, /create.*quest/, /start.*quest/, /deal.*quest/
    ]);
    if (result.called) return true;
    const data = customState(state);
    data.stage.pendingExtraQuests = Number(data.stage.pendingExtraQuests || 0) + 1;
    dispatch("cuddle:extra-quest", { source: "economy-v8" });
    return false;
  }

  function revealAllThemes(state, context) {
    const result = callCandidateMethod(context, [
      /reveal.*all.*theme/, /all.*categor/, /reveal.*categor/, /load.*categor/
    ], [{ all: true }]);
    const data = customState(state);
    data.stage.allThemesRevealed = true;
    dispatch("cuddle:themes-all", { source: "economy-v8" });
    return result.called;
  }

  function showMessage(text) {
    const event = new CustomEvent("cuddle:toast", { detail: { message: text, source: "economy-v8" } });
    document.dispatchEvent(event);
    const toast = document.createElement("div");
    toast.className = "cuddle-v8-toast";
    toast.textContent = text;
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add("is-visible"));
    setTimeout(() => {
      toast.classList.remove("is-visible");
      setTimeout(() => toast.remove(), 300);
    }, 2600);
  }

  function applyCustomEffect(effectId, state, context, original, thisArg, args) {
    const data = customState(state);
    const callOriginal = () => typeof original === "function" ? original.apply(thisArg, args) : undefined;

    switch (effectId) {
      case "quest-reroll-stage": {
        const value = callOriginal();
        addUpgradeStack(state, "quest-reroll-stage", 1);
        data.upgrades["quest-reroll-stage"] = Math.min(1, data.upgrades["quest-reroll-stage"]);
        return value;
      }
      case "bigger-mulligan": {
        const before = currentMulliganSize(state);
        const value = callOriginal();
        const target = Math.min(currentHandSize(state), Math.max(before + 1, currentMulliganSize(state)));
        setMulliganSize(state, target);
        addUpgradeStack(state, "bigger-mulligan", 1);
        return value;
      }
      case "cull-one":
        cullLetters(state, context, 1);
        addUpgradeStack(state, "cull-one", 1);
        return true;
      case "cull-two":
        cullLetters(state, context, 2);
        addUpgradeStack(state, "cull-two", 1);
        return true;
      case "colour-surge": {
        const beforeYellow = firstNumber(state, [(key) => /yellow.*(?:value|money|cash)|(?:value|money|cash).*yellow/.test(key)], 0);
        const beforeGreen = firstNumber(state, [(key) => /green.*(?:value|money|cash)|(?:value|money|cash).*green/.test(key)], 0);
        const value = callOriginal();
        // The engine applies Colour Surge (+1 green); nothing else moves.
        setMatchingNumbers(state, (key) => /yellow.*(?:value|money|cash)|(?:value|money|cash).*yellow/.test(key), beforeYellow, 3);
        setMatchingNumbers(state, (key) => /green.*(?:value|money|cash)|(?:value|money|cash).*green/.test(key), beforeGreen, 3);
        addUpgradeStack(state, "colour-surge", 1);
        return value;
      }
      case "grey-matters": {
        const beforeYellow = firstNumber(state, [(key) => /yellow.*(?:value|money|cash)|(?:value|money|cash).*yellow/.test(key)], 0);
        const beforeGreen = firstNumber(state, [(key) => /green.*(?:value|money|cash)|(?:value|money|cash).*green/.test(key)], 0);
        const value = callOriginal();
        setMatchingNumbers(state, (key) => /yellow.*(?:value|money|cash)|(?:value|money|cash).*yellow/.test(key), beforeYellow, 3);
        setMatchingNumbers(state, (key) => /green.*(?:value|money|cash)|(?:value|money|cash).*green/.test(key), beforeGreen, 3);
        addUpgradeStack(state, "grey-matters", 1);
        return value;
      }
      case "soft-meter": {
        const value = callOriginal();
        addUpgradeStack(state, "soft-meter", 1);
        return value;
      }
      case "yellow-hint":
        addUpgradeStack(state, "yellow-hint", 1);
        return true;
      case "green-hint":
        addUpgradeStack(state, "green-hint", 1);
        return true;
      case "random-quest":
        addUpgradeStack(state, "random-quest", 1);
        return true;
      case "quest-cadence": {
        if (!state.upgrades || typeof state.upgrades !== "object") state.upgrades = {};
        const before = Number(state.upgrades.questCadence || 0);
        const value = callOriginal();
        if (Number(state.upgrades.questCadence || 0) <= before) state.upgrades.questCadence = before + 1;
        state.upgrades.questCadence = Math.min(3, Number(state.upgrades.questCadence || 0));
        return value === undefined ? true : value;
      }
      case "alphabet-compass":
        addUpgradeStack(state, "alphabet-compass", 1);
        return true;
      case "wild-card":
        addUpgradeStack(state, "wild-card", 1);
        return callOriginal();
      case "joker-cache":
        addUpgradeStack(state, "joker-cache", 1);
        return callOriginal();
      case "full-hand-mulligan":
        addHandSize(state, 1);
        setMulliganSize(state, currentHandSize(state));
        addUpgradeStack(state, "full-hand-mulligan", 1);
        return true;
      case "richer-colours":
        setMatchingNumbers(state, (key) => /yellow.*(?:value|money|cash)|(?:value|money|cash).*yellow/.test(key), (value) => value + 3, 3);
        setMatchingNumbers(state, (key) => /green.*(?:value|money|cash)|(?:value|money|cash).*green/.test(key), (value) => value + 3, 3);
        addUpgradeStack(state, "richer-colours", 1);
        return true;
      case "false-letter":
        addUpgradeStack(state, "false-letter", 1);
        return true;
      case "boss-field-notes":
        addUpgradeStack(state, "boss-field-notes", 1);
        return true;
      case "double-quests":
        addUpgradeStack(state, "double-quests", 1);
        return true;
      case "backup-plan":
        addMaxMulligans(state, 1);
        addUpgradeStack(state, "backup-plan", 1);
        return true;
      case "hand-resonance":
        addUpgradeStack(state, "hand-resonance", 1);
        return true;
      case "rarity-lens":
        addUpgradeStack(state, "rarity-lens", 1);
        return true;
      case "letter-count-two": {
        const patchedArgs = args.map((value) => typeof value === "number" && value === 3 ? 2 : value);
        if (typeof original === "function") return original.apply(thisArg, patchedArgs);
        data.stage.letterCountCount = 2;
        return true;
      }
      default:
        return callOriginal();
    }
  }

  function replaceHandlers(def, effectId) {
    if (!isObject(def)) return;
    rememberOriginal(def);
    if (def[APPLY_PATCHED] === effectId) return;
    const keys = ["apply", "activate", "onSelect", "onChoose", "onClaim", "grant", "effect"];
    let replaced = false;
    for (const key of keys) {
      if (typeof def[key] !== "function") continue;
      const original = def[key];
      def[key] = function cuddleEconomyV8Effect(...args) {
        const context = contextFromApply(this, args);
        const state = findState(context, args);
        if (!state) return original.apply(this, args);
        const result = applyCustomEffect(effectId, state, context, original, this, args);
        const data = customState(state);
        if (def.__cuddleV8Tier && Number(data?.flags?.doubleNextReward || 0) > 0) {
          data.flags.doubleNextReward -= 1;
          applyCustomEffect(effectId, state, context, original, this, args);
          showMessage(`${getName(def)} applied twice.`);
          saveCustom(state);
        }
        return result;
      };
      replaced = true;
    }
    if (!replaced) {
      def.apply = function cuddleEconomyV8Effect(...args) {
        const context = contextFromApply(this, args);
        const state = findState(context, args);
        return state ? applyCustomEffect(effectId, state, context, null, this, args) : undefined;
      };
    }
    def.__cuddleV8Effect = effectId;
    def[APPLY_PATCHED] = effectId;
  }

  function transformOrdinaryDefinition(def) {
    if (!isObject(def)) return [];
    const name = norm(getName(def));
    if (REMOVED_REWARDS.has(name)) return [];
    rememberOriginal(def);

    if (name === "second guess quest" || name === "quest reroll") {
      setDescription(def, "Once a stage, swap your quest for a new one for free. Level 2: twice a stage. Level 3: 3 times.");
      setMaxStack(def, 3);
      replaceHandlers(def, "quest-reroll-stage");
    } else if (name === "colour surge" || name === "color surge") {
      setDescription(def, "Green tiles pay 0.5 more points. Level 2: 1 more. Level 3: 2 more.");
      replaceHandlers(def, "colour-surge");
    } else if (name === "grey matters" || name === "gray matters") {
      setDescription(def, "Grey tiles are worth 1 point more. Yellow and green values are unchanged.");
      replaceHandlers(def, "grey-matters");
    } else if (name === "wild card") {
      setDescription(def, "Begin every stage with one Joker in the active pouch.");
      replaceHandlers(def, "wild-card");
    } else if (name === "softer cuddle meter") {
      setDescription(def, "The Cuddle Meter fills up 2 tiles sooner. Level 2: 4 tiles sooner. Level 3: 6 tiles sooner.");
      setMaxStack(def, 6);
      replaceHandlers(def, "soft-meter");
    } else if (name === "bigger cuddle") {
      setDescription(def, "Upgrades what a full Cuddle Meter gives: a free mulligan, then a random consonant tested, then a Joker card, then a letter in its exact place.");
      setMaxStack(def, 3);
    } else if (name === "joker cache") {
      setDescription(def, "One extra Joker card every stage.");
      replaceHandlers(def, "joker-cache");
    }

    const updatedName = norm(getName(def));
    const tier = ORDINARY_TIER_BY_NAME.get(updatedName);
    if (tier) setTier(def, tier);
    return [def];
  }

  // Each copy adds one tile per guess that shows an arrow toward the
  // secret's letter in that spot (cuddle-compass.js draws them). Four
  // copies is the cap: past that it would read the whole row.
  const ALPHABET_COMPASS_MAX = 3;

  function makeAlphabetCompassReward(template) {
    const def = cloneDefinition(template || {});
    setName(def, "Alphabet Compass");
    setId(def, "alphabet-compass");
    setDescription(def, "After every guess, one of its tiles shows an arrow: ← the answer's letter there comes earlier in the alphabet, → later, – it matches. A second copy adds a tile.");
    setTier(def, TIERS.EPIC);
    setMaxStack(def, ALPHABET_COMPASS_MAX);
    def.icon = "\u{1F9ED}";
    def.available = (state) => upgradeStack(state, "alphabet-compass") < ALPHABET_COMPASS_MAX - 1;
    replaceHandlers(def, "alphabet-compass");
    return def;
  }

  // The third copy: every tile of every guess gets an arrow (cuddle-compass.js).
  function makeFullAlphabetCompassReward(template) {
    const def = makeAlphabetCompassReward(template);
    setName(def, "Full Alphabet Compass");
    setDescription(def, "Completes the Alphabet Compass: its arrows also tell near from far. A single arrow means the answer's letter is within 7 letters; a double arrow (⇇ ⇉) means more than 7.");
    setTier(def, TIERS.LEGENDARY);
    def.available = (state) => upgradeStack(state, "alphabet-compass") === ALPHABET_COMPASS_MAX - 1;
    return def;
  }

  // Quest Cadence: a regular Rare badge (Surprise Assignment folded in).
  // Each level adds a quest guess: 3, then 1, then 4 (the engine's
  // upgrades.questCadence, read by its quest timing).
  function makeQuestCadenceReward(template) {
    const def = cloneDefinition(template || {});
    setName(def, "Quest Cadence");
    setId(def, "questCadence");
    setDescription(def, "One more quest a stage: guess 3 gets one too (quests on 2, 3, 5). Level 2 adds guess 1, level 3 guess 4. One quest at a time.");
    setTier(def, TIERS.RARE);
    setMaxStack(def, 3);
    def.icon = "\u2757";
    def.available = (state) => Number(state?.upgrades?.questCadence || 0) < 3;
    replaceHandlers(def, "quest-cadence");
    return def;
  }

  function transformOrdinaryCatalog(items) {
    const out = [];
    let template = null;
    for (const original of items) {
      if (!isObject(original)) continue;
      template ||= original;
      const transformed = transformOrdinaryDefinition(original);
      for (const def of transformed) {
        const key = norm(getName(def));
        if (!key || out.some((existing) => norm(getName(existing)) === key)) continue;
        out.push(def);
      }
    }
    if (!out.some((def) => norm(getName(def)) === "quest cadence")) {
      out.push(makeQuestCadenceReward(template));
    }
    if (!out.some((def) => norm(getName(def)) === "alphabet compass")) {
      out.push(makeAlphabetCompassReward(template));
    }
    if (!out.some((def) => norm(getName(def)) === "full alphabet compass")) {
      out.push(makeFullAlphabetCompassReward(template));
    }
    for (const def of out) catalog.ordinary.set(norm(getName(def)), def);
    return out;
  }

  function transformBossDefinition(def) {
    if (!isObject(def)) return def;
    let name = norm(getName(def));
    rememberOriginal(def);
    def.__cuddleV8Boss = true;

    if (name === "full hand mulligan") {
      setDescription(def, "Every mulligan may replace the full current hand, and permanent hand size increases by 1.");
      replaceHandlers(def, "full-hand-mulligan");
    } else if (name === "richer colours" || name === "richer colors") {
      setDescription(def, "Yellow and green tiles each gain +$3.");
      replaceHandlers(def, "richer-colours");
    } else if (name === "position peek") {
      setName(def, "False-Letter Scout");
      setId(def, "false-letter-scout");
      setDescription(def, "After every turn in a stage, mark one untested letter that is not in the answer as incorrect.");
      setTier(def, TIERS.LEGENDARY);
      replaceHandlers(def, "false-letter");
      name = "false letter scout";
    } else if (name === "margin note") {
      setName(def, "Boss Field Notes");
      setId(def, "boss-field-notes");
      setDescription(def, "At the start of every future boss, reveal one green position and one additional yellow letter.");
      replaceHandlers(def, "boss-field-notes");
      name = "boss field notes";
    } else if (name === "backup plan") {
      setDescription(def, "Starting with the stage after this boss, increase maximum mulligans by 1 in every stage.");
      replaceHandlers(def, "backup-plan");
    } else if (name === "golden thread") {
      setName(def, "Hand Resonance");
      setId(def, "hand-resonance");
      setDescription(def, "When the answer can be made from the current hand and reusable letters, your hand gently wiggles without giving away any letter.");
      replaceHandlers(def, "hand-resonance");
      name = "hand resonance";
    } else if (name === "clear sight") {
      setName(def, "Rarity Lens");
      setId(def, "rarity-lens");
      setDescription(def, "Future reward rolls use 35% common, 40% rare and 25% epic odds.");
      replaceHandlers(def, "rarity-lens");
      name = "rarity lens";
    }

    if (LEGENDARY_BOSS_NAMES.has(name)) setTier(def, TIERS.LEGENDARY);
    catalog.boss.set(norm(getName(def)), def);
    return def;
  }

  function transformBossCatalog(items) {
    return items.map(transformBossDefinition);
  }

  function transformQuestDefinition(def) {
    if (!isObject(def)) return def;
    const name = norm(getName(def));
    if (name === "letter count") {
      setDescription(def, "Reveal how many times two selected consonants occur in the answer.");
      for (const key of ["count", "letterCount", "selectionCount", "choices"]) {
        if (key in def && typeof def[key] === "number") def[key] = 2;
      }
      replaceHandlers(def, "letter-count-two");
    }
    catalog.quest.set(name, def);
    return def;
  }

  function transformQuestCatalog(items) {
    return items.map(transformQuestDefinition);
  }

  function gameFor(context, state) {
    if (isObject(context) && context.state && (!state || context.state === state)) return context;
    try {
      const active = window.CuddleBranchMap && typeof window.CuddleBranchMap.getActiveGame === "function"
        ? window.CuddleBranchMap.getActiveGame()
        : null;
      if (active && (!state || active.state === state)) return active;
    } catch (_) {
      // No game to ask.
    }
    return null;
  }

  function isMaxedReward(def, context, state) {
    const tree = window.CuddleSkillTree;
    if (!tree || typeof tree.findNodeByName !== "function" || typeof tree.level !== "function") return false;
    const node = tree.findNodeByName(getName(def));
    const cap = Number(node && node.maxLevel);
    if (!node || !Number.isFinite(cap) || cap <= 0) return false;
    const game = gameFor(context, state);
    if (!game) return false;
    if (typeof node.level === "function") return tree.level(game, node) >= cap;
    // No level reader for this one: count it in the run's reward history.
    // (Position Peek is a one-off you can take again.)
    if (node.id === "revealGreen") return false;
    const wanted = norm(node.title);
    const taken = (Array.isArray(game.state?.rewardBookHistory) ? game.state.rewardBookHistory : [])
      .filter((entry) => entry && norm(entry.title) === wanted).length;
    return taken >= cap;
  }

  function rewardAvailable(def, context, state) {
    if (!isObject(def)) return false;
    for (const key of ["available", "isAvailable", "eligible", "condition", "canApply", "shouldOffer"]) {
      if (typeof def[key] !== "function") continue;
      try {
        if (!def[key].call(context, state, context)) return false;
      } catch (_) {
        // A condition with an unknown signature should not make the reward disappear.
      }
    }
    const name = norm(getName(def));
    // Greyscale is a one-time pick (the engine keeps its count).
    if ((name === "greyscale" || name === "grayscale") && Number(state?.balanceRewardCounts?.greyscale) >= 3) return false;
    if ((name === "colour surge" || name === "color surge") && Number(state?.balanceRewardCounts?.colourTrade) >= 3) return false;
    // Theme Sense tops out at level 3 (every theme shown).
    if (name === "theme sense" && Number(state?.cuddleCampaign?.categorySense) >= 3) return false;
    // Any reward already at its top level isn't offered again (reward
    // screens, packs, shop). The badge page (cuddle-skill-tree.js) knows each
    // reward's level and cap.
    if (isMaxedReward(def, context, state)) return false;
    // A first run leaves quests and special squares out (cuddle-first-run.js).
    if (window.CuddleFirstRun && window.CuddleFirstRun.hidesReward(getId(def) || getName(def), state)) return false;
    // Badges the player hasn't unlocked yet (cuddle-unlocks.js).
    if (window.CuddleUnlocks && window.CuddleUnlocks.hidesReward(getId(def), getName(def))) return false;
    return !REMOVED_REWARDS.has(name);
  }

  // The reward catalog is learnt when the game first builds its upgrade
  // list. A pack or shop drawn before any reward screen (the free Starting
  // Pack) would find it empty, so build it first.
  function primeCatalog(game) {
    if (catalog.ordinary.size >= 20 || !game || typeof game._upgradeCatalog !== "function") return;
    try {
      game._upgradeCatalog();
    } catch (_error) {
      // The draw below copes with whatever is known.
    }
  }

  // A badge whose later level is a bigger step can be offered at a higher
  // rarity for that pick (the registry's `levelTiers`, e.g. Bigger
  // Cuddle's last level is Epic): a copy of its card wears that rarity.
  function atNextLevelTier(def, state) {
    const tree = window.CuddleSkillTree;
    const node = tree && typeof tree.resolve === "function" ? tree.resolve(getId(def) || getName(def)) : null;
    if (!node || !node.levelTiers || typeof tree.level !== "function") return def;
    let level = 0;
    try { level = Number(tree.level({ state }, node)) || 0; } catch (_) { level = 0; }
    const tier = node.levelTiers[level + 1];
    if (!tier || tier === def.__cuddleV8Tier) return def;
    const copy = Object.assign(Object.create(Object.getPrototypeOf(def)), def);
    setTier(copy, tier);
    return copy;
  }

  function allOrdinaryCandidates(context, state) {
    const ordinary = [...catalog.ordinary.values()];
    for (const def of catalog.boss.values()) {
      if (def.__cuddleV8Tier === TIERS.LEGENDARY || LEGENDARY_BOSS_NAMES.has(norm(getName(def)))) ordinary.push(def);
    }
    ordinary.push(...LEGENDARY_PICKS);
    const unique = new Map();
    for (const def of ordinary) {
      if (RETIRED_NAMES.has(norm(getName(def))) || !rewardAvailable(def, context, state)) continue;
      unique.set(norm(getName(def)), atNextLevelTier(def, state));
    }
    return [...unique.values()];
  }

  // The shop's and packs' pool: the candidates above, minus any reward-screen
  // badge the game's live list has switched off right now (Improve with
  // nothing to raise, culls past the cap...). The cache above only ever
  // grows, so without this the shop sold badges that did nothing.
  let readingLive = false;
  function liveCandidates(game, state) {
    const pool = allOrdinaryCandidates(game, state);
    // Asked again from inside the live list itself: the plain pool.
    if (readingLive) return pool;
    let live = null;
    readingLive = true;
    try {
      if (game && typeof game._upgradeCatalog === "function") {
        live = new Set((game._upgradeCatalog() || []).map((def) => norm(getName(def))));
      }
    } catch (_error) {
      live = null;
    } finally {
      readingLive = false;
    }
    if (!live || !live.size) return pool;
    return pool.filter((def) => {
      const name = norm(getName(def));
      return live.has(name) || !catalog.ordinary.has(name);
    });
  }

  // Surprise Assignment was folded into Quest Cadence: not offered any more
  // (a run that holds it has its copies turned into Quest Cadence levels).
  const RETIRED_NAMES = new Set(["surprise assignment"]);
  // Badges that turn up more often within their rarity: each extra weight
  // is one more ticket in the draw.
  const FAVOURED = Object.freeze({ "money point squares": 2, "bonus squares": 2 });

  function chooseSameTier(count, context, state, seed = null) {
    const pool = liveCandidates(context, state);
    const grouped = {
      common: pool.filter((def) => def.__cuddleV8Tier === TIERS.COMMON),
      rare: pool.filter((def) => def.__cuddleV8Tier === TIERS.RARE),
      epic: pool.filter((def) => def.__cuddleV8Tier === TIERS.EPIC),
      legendary: pool.filter((def) => def.__cuddleV8Tier === TIERS.LEGENDARY)
    };
    const enough = Object.keys(grouped).filter((tier) => grouped[tier].length >= count);
    const available = enough.length ? enough : Object.keys(grouped).filter((tier) => grouped[tier].length > 0);
    const lens = hasNamedUpgrade(state, ["rarity lens"]) || upgradeStack(state, "rarity-lens") > 0;
    const world = Math.max(0, Math.min(2, Array.isArray(state && state.bossGatesDone) ? state.bossGatesDone.length : 0));
    const weights = WORLD_WEIGHTS[world][lens ? 1 : 0];
    const tier = weightedTier(weights, available, seed);
    const tickets = [];
    (grouped[tier] || []).forEach((def) => {
      for (let n = 0; n < (FAVOURED[norm(getName(def))] || 1); n += 1) tickets.push(def);
    });
    const selected = [...new Set(shuffle(tickets, seed == null ? null : `${seed}:shuffle`))].slice(0, count);
    selected.forEach((def) => { def.__cuddleV8OfferTier = tier; });
    return selected;
  }

  function isRewardArray(items) {
    if (!Array.isArray(items) || items.length < 1) return false;
    return items.filter(isObject).some((item) => KNOWN_ORDINARY_NAMES.has(norm(getName(item))) || item.__cuddleV8Tier);
  }

  function isBossArray(items) {
    if (!Array.isArray(items) || items.length < 1) return false;
    return items.filter(isObject).some((item) => KNOWN_BOSS_NAMES.has(norm(getName(item))) || item.__cuddleV8Boss);
  }

  function isQuestArray(items) {
    if (!Array.isArray(items) || items.length < 1) return false;
    return items.filter(isObject).some((item) => QUEST_REWARD_NAMES.has(norm(getName(item))));
  }

  function isShopArray(items) {
    if (!Array.isArray(items) || items.length < 1) return false;
    return items.filter(isObject).some((item) => SHOP_BASE_NAMES.has(norm(getName(item))) || item.__cuddleV8ShopAction);
  }

  function sourceNameCount(source, names) {
    const text = norm(source);
    let count = 0;
    for (const name of names) if (text.includes(name)) count += 1;
    return count;
  }

  function postProcessArray(items, meta) {
    if (!Array.isArray(items)) return items;
    const { context, source, name } = meta;
    const state = findState(context, []);

    if (isShopArray(items) || sourceNameCount(source, SHOP_BASE_NAMES) >= 2) {
      return transformShopCatalog(items, context, state);
    }
    if (isQuestArray(items) || sourceNameCount(source, QUEST_REWARD_NAMES) >= 3) {
      return transformQuestCatalog(items);
    }
    const ordinaryCatalogLike = sourceNameCount(source, KNOWN_ORDINARY_NAMES) >= 4 || items.length >= 10 && isRewardArray(items);
    if (ordinaryCatalogLike) return transformOrdinaryCatalog(items);

    const bossCatalogLike = sourceNameCount(source, KNOWN_BOSS_NAMES) >= 4 || items.length >= 8 && isBossArray(items);
    if (bossCatalogLike) return transformBossCatalog(items);

    if (isRewardArray(items) && items.length >= 2 && items.length <= 8 && state) {
      const selected = chooseSameTier(items.length, context, state, `${seedKey(state)}:${stageIdentity(state)}:${name}:${offerSalt(context)}`);
      return selected.length === items.length ? selected : items;
    }
    return items;
  }

  // Each reward offer rolls a fresh salt from the game's seeded random
  // (cuddle-seed.js), so offers are new every time yet replay with the seed.
  function offerSalt(context) {
    const game = isObject(context) && typeof context.random === "function" ? context : null;
    return game ? Math.floor(game.random() * 1e9) : Date.now();
  }

  function postProcessValue(value, meta, depth = 0) {
    if (depth > 2) return value;
    if (Array.isArray(value)) return postProcessArray(value, meta);
    if (!isObject(value) || value instanceof Node) return value;

    const copy = value;
    for (const key of ["choices", "options", "rewards", "items", "offers", "pool", "catalog", "upgrades"]) {
      if (Array.isArray(copy[key])) copy[key] = postProcessArray(copy[key], meta);
    }

    // Update challenge previews and payout objects.
    const text = norm(`${getName(copy)} ${copy.type ?? ""} ${copy.kind ?? ""}`);
    if (/challenge/.test(text)) {
      const state = findState(meta.context, []);
      const node = currentNode(state);
      const world = Number(node?.challengeWorld || node?.world || 1);
      const amount = Number(node?.challengeReward || node?.cashReward || 0);
      if (amount > 0) {
        for (const key of ["reward", "cashReward", "moneyReward", "bonusMoney", "challengeReward", "payout"]) {
          if (key in copy && typeof copy[key] === "number") copy[key] = amount;
        }
        for (const key of ["description", "desc", "details", "subtitle"]) {
          if (typeof copy[key] === "string") copy[key] = copy[key].replace(/\+?\$\s*\d+/g, `+$${amount}`).replace(/world\s*[123]/ig, `World ${world}`);
        }
      }
    }
    return copy;
  }

  function activeRarityClass(name) {
    const key = norm(name);
    const def = catalog.ordinary.get(key) || catalog.boss.get(key);
    return def?.__cuddleV8Tier || "";
  }

  // Where an upgrade sits inside its rarity's price range (0 = cheapest,
  // 1 = dearest), from a value pass over full-run simulations plus each
  // reward's rules: flat point payers by their measured points a stage,
  // clue rewards by how much of the answer they give away. Unlisted
  // rewards sit in the middle. A small seeded wobble (+/- $2) keeps two
  // shops from reading identically.
  const PRICE_POSITION = Object.freeze({
    // Common ($25-40)
    extraMulligans: 0.6, questRefreshes: 0.15, questPoints: 0.5, questReroll: 0.15,
    mulliganSize: 0.5, storybookStart: 0.6, wideChoice: 0.55, mulliganTiles: 0.35,
    mulliganValueBoost: 0.6, earlySolveBoost: 0.35, colourTrade: 0.5, greyscale: 0.7,
    coachMeterThreshold: 0.45, umtVowelBounty: 0.55,
    umtTreasureHunter: 0.5, bonusSquares: 0.4,
    // Rare ($50-70)
    treasureMap: 0.55, jokerTiles: 0.5, handSizeBoost: 0.9, greenCount: 0.25, umtEchoFinder: 0.2,
    categorySense: 0.6, coachPossibleAnswers: 0.7, coachMeterReward: 0.35,
    umtCullOne: 0.4, "surprise-assignment": 0.3, umtJokerCache: 0.75, umtRainyDay: 0.6, umtEncore: 0.7,
    umtVowelLamp: 0.5, umtMistakeShield: 0.35, umtHaggler: 0.2,
    // Epic ($75-100)
    oracleTiles: 0.45, "alphabet-compass": 0.6, umtConsonantSweep: 0.8, umtDoubleDown: 0.35,
    umtYellowHint: 0.95, umtPatternLens: 0.7
  });

  function priceForTier(tier, seed, id) {
    const range = PRICE_RANGES[tier] || PRICE_RANGES.common;
    const position = id != null && Object.prototype.hasOwnProperty.call(PRICE_POSITION, id) ? PRICE_POSITION[id] : 0.5;
    const base = range[0] + (range[1] - range[0]) * position;
    const wobble = randomInt(-2, 2, `${seed}:wobble`);
    return Math.max(range[0], Math.min(range[1], Math.round(base + wobble)));
  }

  function shopPriceKey(item) {
    for (const key of ["price", "cost", "amount", "value"]) {
      if (key in item && typeof item[key] === "number") return key;
    }
    return "price";
  }

  function setShopPrice(item, price) {
    const key = shopPriceKey(item);
    item[key] = price;
    item.price = price;
    item.cost = price;
  }

  function installShopHandlers(item, action) {
    item.__cuddleV8ShopAction = action;
    const handler = function cuddleV8ShopPurchase(...args) {
      const context = contextFromApply(this, args);
      const state = findState(context, args);
      if (!state) return false;
      const price = Number(item.price ?? item.cost ?? 0);
      if (!spendMoney(state, price)) {
        showMessage(`You need $${price}.`);
        return false;
      }
      applyShopAction(state, context, action);
      dispatch("cuddle:shop-purchase", { item: getName(item), price, source: "economy-v8" });
      saveCustom(state);
      return true;
    };
    let assigned = false;
    for (const key of ["buy", "purchase", "apply", "activate", "onPurchase", "effect", "onBuy"]) {
      if (key in item || key === "purchase") {
        item[key] = handler;
        assigned = true;
      }
    }
    if (!assigned) item.purchase = handler;
  }

  function makeShopItem(template, id, name, description, price, action) {
    const item = cloneDefinition(template || {});
    setId(item, id);
    setName(item, name);
    setDescription(item, description);
    setShopPrice(item, price);
    installShopHandlers(item, action);
    return item;
  }

  function queuePouch(state, key, amount = 1) {
    const data = customState(state);
    data.pouch[key] = Number(data.pouch[key] || 0) + amount;
    saveCustom(state);
    renderPouchButton();
  }

  function applyShopAction(state, context, action) {
    const data = customState(state);
    switch (action.type) {
      case "pouch":
        queuePouch(state, action.key, Number(action.amount || 1));
        break;
      case "permanent":
        applyDefinition(action.definition, context, state);
        break;
      default:
        data.flags[action.type] = Number(data.flags[action.type] || 0) + Number(action.amount || 1);
        saveCustom(state);
        break;
    }
  }

  function applyDefinition(def, context, state) {
    if (!isObject(def)) return false;
    for (const key of ["apply", "activate", "onSelect", "onChoose", "onClaim", "grant", "effect"]) {
      if (typeof def[key] === "function") {
        try {
          def[key].call(context, state, context);
          return true;
        } catch (_) {
          try { def[key].call(context); return true; } catch (_) { /* continue */ }
        }
      }
    }
    return false;
  }

  function permanentShopItems(template, context, state, count = 3) {
    const pool = liveCandidates(context, state);
    const grouped = {
      common: pool.filter((def) => def.__cuddleV8Tier === TIERS.COMMON),
      rare: pool.filter((def) => def.__cuddleV8Tier === TIERS.RARE),
      epic: pool.filter((def) => def.__cuddleV8Tier === TIERS.EPIC),
      legendary: pool.filter((def) => def.__cuddleV8Tier === TIERS.LEGENDARY)
    };
    const selected = [];
    const seedBase = `${seedKey(state)}:${stageIdentity(state)}:shop:${customState(state)?.shop?.visit || 0}`;
    for (let index = 0; index < count; index += 1) {
      const availableTiers = Object.keys(grouped).filter((tier) => grouped[tier].length > 0);
      const tier = weightedTier(SHOP_WEIGHTS, availableTiers, `${seedBase}:tier:${index}`);
      const choices = shuffle(grouped[tier], `${seedBase}:choice:${index}`);
      const def = choices.find((candidate) => !selected.some((existing) => existing.definition === candidate));
      if (!def) continue;
      const price = priceForTier(tier, `${seedBase}:price:${index}:${getId(def)}`, getId(def));
      const item = makeShopItem(
        template,
        `permanent-${getId(def)}`,
        getName(def),
        `${def.description ?? def.desc ?? "A badge for the rest of the run."} [${tier.toUpperCase()}]`,
        price,
        { type: "permanent", definition: def }
      );
      item.rarity = tier;
      item.__cuddleV8Permanent = true;
      selected.push({ item, definition: def });
    }
    return selected.map((entry) => entry.item);
  }

  function transformShopCatalog(items, context, state) {
    if (!state) return items;
    const data = customState(state);
    data.shop.visit = Number(data.shop.visit || 0) + 1;
    const source = [];
    let template = catalog.shopTemplate || items.find(isObject) || {};
    catalog.shopTemplate = template;

    for (const original of items) {
      if (!isObject(original)) continue;
      const item = original;
      const name = norm(getName(item));
      if (name === "permanent secrets counter" || name === "permanent guesser hint") continue;
      if (name === "pocket joker") {
        setDescription(item, "Place one Pocket Joker in the pouch. Activate it during a stage when you choose.");
        installShopHandlers(item, { type: "pouch", key: "pocketJoker", amount: 1 });
      } else if (name === "ten letter cull" || name === "ten-letter cull") {
        setName(item, "Five-Letter Cull");
        setDescription(item, "Place a token in the pouch. Activate it to remove five non-answer letters in the next boss.");
        installShopHandlers(item, { type: "pouch", key: "bossCullFive", amount: 1 });
      } else if (name === "regular wordle hands") {
        setName(item, "Boss Mulligan Kit");
        setDescription(item, "Place a token in the pouch. Activate it to gain +3 mulligans in the next boss.");
        installShopHandlers(item, { type: "pouch", key: "bossMulligansThree", amount: 1 });
      }
      source.push(item);
    }

    const consumables = [
      makeShopItem(template, "theme-atlas-token", "Theme Atlas", "Pouch item: reveal every available theme in the next stage.", 20, { type: "pouch", key: "allThemesNext", amount: 1 }),
      makeShopItem(template, "two-stage-cull", "Twin-Stage Cull", "Pouch item: remove three non-answer letters in each of the next two normal stages.", 26, { type: "pouch", key: "cullThreeTwoStages", amount: 1 }),
      makeShopItem(template, "echo-voucher", "Echo Voucher", "Pouch item: apply the next permanent reward twice in total.", 30, { type: "pouch", key: "doubleNextReward", amount: 1 }),
      makeShopItem(template, "borrowed-pocket", "Borrowed Pocket", "Pouch item: gain +1 hand size in each of the next two normal stages.", 24, { type: "pouch", key: "handPlusOneTwoStages", amount: 1 }),
      makeShopItem(template, "boss-mulligan-token", "Boss Mulligan Token", "Pouch item: gain +2 mulligans in the next boss.", 18, { type: "pouch", key: "bossMulligansTwo", amount: 1 }),
      makeShopItem(template, "boss-sweep-token", "Boss Letter Sweep", "Pouch item: remove three non-answer letters in the next boss.", 20, { type: "pouch", key: "bossCullThree", amount: 1 }),
      makeShopItem(template, "stage-mulligan-token", "Stage Mulligan Coupon", "Pouch item: gain +1 mulligan in the next normal stage.", 12, { type: "pouch", key: "stageMulliganOne", amount: 1 }),
      makeShopItem(template, "yellow-lantern-token", "Yellow Lantern", "Pouch item: gain one yellow hint in the next stage.", 14, { type: "pouch", key: "yellowHintNext", amount: 1 }),
      makeShopItem(template, "joker-token", "Joker Token", "Pouch item: gain one Joker in the current or next stage.", 16, { type: "pouch", key: "pocketJoker", amount: 1 })
    ];

    const seed = `${seedKey(state)}:${stageIdentity(state)}:consumables`;
    source.push(...shuffle(consumables, seed).slice(0, 4));
    source.push(...permanentShopItems(template, context, state, 3));
    saveCustom(state);
    return source;
  }

  function activatePouchItem(state, context, key) {
    const data = customState(state);
    if (!data?.pouch || Number(data.pouch[key] || 0) <= 0) return false;
    const consume = () => {
      data.pouch[key] -= 1;
      if (data.pouch[key] <= 0) delete data.pouch[key];
      saveCustom(state);
      renderPouchButton();
    };

    switch (key) {
      case "pocketJoker": addJokers(state, 1); consume(); return true;
      case "allThemesNext": data.flags.allThemesNext = Number(data.flags.allThemesNext || 0) + 1; consume(); return true;
      case "cullThreeTwoStages": data.flags.cullThreeStagesLeft = Number(data.flags.cullThreeStagesLeft || 0) + 2; consume(); return true;
      case "doubleNextReward": data.flags.doubleNextReward = Number(data.flags.doubleNextReward || 0) + 1; consume(); return true;
      case "handPlusOneTwoStages": data.flags.handPlusOneStagesLeft = Number(data.flags.handPlusOneStagesLeft || 0) + 2; consume(); return true;
      case "bossMulligansThree": data.flags.bossMulligansThree = Number(data.flags.bossMulligansThree || 0) + 1; consume(); return true;
      case "bossMulligansTwo": data.flags.bossMulligansTwo = Number(data.flags.bossMulligansTwo || 0) + 1; consume(); return true;
      case "bossCullFive": data.flags.bossCullFive = Number(data.flags.bossCullFive || 0) + 1; consume(); return true;
      case "bossCullThree": data.flags.bossCullThree = Number(data.flags.bossCullThree || 0) + 1; consume(); return true;
      case "stageMulliganOne": data.flags.stageMulliganOne = Number(data.flags.stageMulliganOne || 0) + 1; consume(); return true;
      case "yellowHintNext": data.flags.yellowHintNext = Number(data.flags.yellowHintNext || 0) + 1; consume(); return true;
      default: return false;
    }
  }

  function pouchLabels() {
    return {
      pocketJoker: "Pocket Joker",
      allThemesNext: "Theme Atlas",
      cullThreeTwoStages: "Twin-Stage Cull",
      doubleNextReward: "Echo Voucher",
      handPlusOneTwoStages: "Borrowed Pocket",
      bossMulligansThree: "Boss Mulligan Kit",
      bossMulligansTwo: "Boss Mulligan Token",
      bossCullFive: "Five-Letter Cull",
      bossCullThree: "Boss Letter Sweep",
      stageMulliganOne: "Stage Mulligan Coupon",
      yellowHintNext: "Yellow Lantern"
    };
  }

  // The states this tick found (see tick), so the pouch button and the
  // payout sweeps don't scan every context again.
  let tickStates = null;

  function activeState() {
    if (tickStates && tickStates.length) return tickStates[0][1];
    let best = null;
    let score = -1;
    for (const context of contextList) {
      const state = findState(context, []);
      const next = stateScore(state);
      if (next > score) {
        best = state;
        score = next;
      }
    }
    return best;
  }

  function renderPouchButton() {
    const state = activeState();
    const data = state ? customState(state) : null;
    const count = data ? Object.values(data.pouch || {}).reduce((sum, value) => sum + Number(value || 0), 0) : 0;
    let button = document.getElementById("cuddle-v8-pouch-button");
    if (!count) {
      button?.remove();
      document.getElementById("cuddle-v8-pouch-dialog")?.remove();
      return;
    }
    if (!button) {
      button = document.createElement("button");
      button.id = "cuddle-v8-pouch-button";
      button.className = "cuddle-v8-pouch-button";
      button.type = "button";
      button.addEventListener("click", openPouchDialog);
      document.body.appendChild(button);
    }
    button.innerHTML = `<span aria-hidden="true">◈</span><span>Pouch</span><b>${count}</b>`;
    button.setAttribute("aria-label", `Open Cuddle pouch, ${count} item${count === 1 ? "" : "s"}`);
  }

  function openPouchDialog() {
    const state = activeState();
    if (!state) return;
    const data = customState(state);
    document.getElementById("cuddle-v8-pouch-dialog")?.remove();
    const overlay = document.createElement("div");
    overlay.id = "cuddle-v8-pouch-dialog";
    overlay.className = "cuddle-v8-pouch-overlay";
    const dialog = document.createElement("section");
    dialog.className = "cuddle-v8-pouch-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Cuddle pouch");
    const labels = pouchLabels();
    const entries = Object.entries(data.pouch || {}).filter(([, value]) => Number(value) > 0);
    dialog.innerHTML = `
      <header><h2>Cuddle Pouch</h2><button type="button" class="cuddle-v8-close" aria-label="Close">×</button></header>
      <p>Activate an item now. Stage-targeted items are queued for the next eligible stage.</p>
      <div class="cuddle-v8-pouch-list"></div>`;
    const list = dialog.querySelector(".cuddle-v8-pouch-list");
    for (const [key, value] of entries) {
      const row = document.createElement("div");
      row.className = "cuddle-v8-pouch-item";
      row.innerHTML = `<span>${labels[key] || key}</span><b>×${value}</b><button type="button">Activate</button>`;
      row.querySelector("button").addEventListener("click", () => {
        const context = [...contextList][0] || state;
        if (activatePouchItem(state, context, key)) {
          overlay.remove();
          showMessage(`${labels[key] || key} activated.`);
        }
      });
      list.appendChild(row);
    }
    const close = () => overlay.remove();
    dialog.querySelector(".cuddle-v8-close").addEventListener("click", close);
    overlay.addEventListener("click", (event) => { if (event.target === overlay) close(); });
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);
  }

  function transformQuietForge(value) {
    if (!isObject(value)) return;
    const title = norm(getName(value));
    if (title !== "quiet forge") return;
    const choices = value.choices ?? value.options ?? value.actions;
    if (!Array.isArray(choices)) return;
    const strong = choices.find((choice) => /upgrade|badge/.test(norm(`${getName(choice)} ${choice.description ?? choice.desc ?? ""}`)));
    if (!strong || strong.__cuddleV8QuietForge) return;
    setDescription(strong, String(strong.description ?? strong.desc ?? "Receive badges.").replace(/(?:one|a)\s+random\s+(?:permanent\s+)?(?:upgrade|badge)/i, "two random badges"));
    for (const key of ["apply", "activate", "onSelect", "onChoose", "effect"]) {
      if (typeof strong[key] !== "function") continue;
      const original = strong[key];
      strong[key] = function cuddleV8QuietForge(...args) {
        const result = original.apply(this, args);
        const context = contextFromApply(this, args);
        const state = findState(context, args);
        const choices2 = state ? chooseSameTier(1, context, state, `${stageIdentity(state)}:quiet-forge`) : [];
        if (choices2[0]) applyDefinition(choices2[0], context, state);
        return result;
      };
    }
    strong.__cuddleV8QuietForge = true;
  }

  function processNestedEvents(value, depth = 0) {
    if (depth > 4 || !isObject(value)) return;
    if (Array.isArray(value)) {
      value.forEach((item) => processNestedEvents(item, depth + 1));
      return;
    }
    transformQuietForge(value);
    for (const child of Object.values(value)) {
      if (isObject(child) && !(child instanceof Node)) processNestedEvents(child, depth + 1);
    }
  }

  function shouldPatchObjectName(name) {
    return /cuddle|quest|reward|shop|campaign|coach|branch|money|wordle|game|engine|stage|map/i.test(String(name));
  }

  function patchMethod(holder, receiver, name, label) {
    if (!holder || name === "constructor" || BUILTIN_PROTOTYPES.has(holder) || isDomRuntimeObject(holder)) return;
    const descriptor = Object.getOwnPropertyDescriptor(holder, name);
    if (!descriptor || typeof descriptor.value !== "function") return;
    const original = descriptor.value;
    if (original[PATCHED] || isNativeFunction(original)) return;
    const source = Function.prototype.toString.call(original);
    const sourceNorm = norm(source);

    // Disable legacy repeating automatic-hint schedulers. Exact one-time hints are
    // administered by the stage watcher below.
    const isLegacyAutoHint = /hint/.test(norm(name)) && /every|interval|schedule|automatic|auto/.test(sourceNorm + " " + norm(name)) && /easy|medium|hard|guess/.test(sourceNorm);

    // Replace the old four-step Cuddle Meter reward resolver with five steps.
    const isMeterResolver = /cuddle/.test(sourceNorm + " " + norm(label)) && /meter/.test(sourceNorm + " " + norm(name)) &&
      ["mulligan", "joker", "hint", "row"].filter((word) => sourceNorm.includes(word)).length >= 3;

    const wrapped = function cuddleEconomyV8Wrapped(...args) {
      const context = this || receiver;
      if (isObject(context)) {
        contextList.add(context);
        if (!seenContexts.has(context)) seenContexts.add(context);
      }
      const state = findState(context, args);

      const isLegacyHintGrant = isLegacyAutoHint && /grant|give|reveal|apply|trigger|award/.test(norm(name));
      if (isLegacyHintGrant && state) return undefined;
      if (isMeterResolver && state) {
        const level = Math.max(0, Math.min(2, upgradeStack(state, "bigger-cuddle") || firstNumber(state, [(key) => /biggercuddle|meterrewardlevel|cuddletier/.test(key)], 0)));
        return grantMeterReward(state, context, level);
      }

      let result;
      try {
        result = original.apply(context, args);
      } catch (error) {
        throw error;
      }
      const meta = { context, source, name, label, args };
      if (isLegacyAutoHint && state && isObject(result)) {
        for (const object of shallowObjects(result, 2)) {
          for (const [key, value] of safeOwnEntries(object)) {
            if (typeof value === "number" && /every|interval|frequency|repeat/.test(norm(key))) object[key] = 0;
          }
        }
      }
      if (result && typeof result.then === "function") {
        return result.then((resolved) => {
          const processed = postProcessValue(resolved, meta);
          processNestedEvents(processed);
          return processed;
        });
      }
      const processed = postProcessValue(result, meta);
      processNestedEvents(processed);
      return processed;
    };
    Object.defineProperty(wrapped, PATCHED, { value: true });
    Object.defineProperty(wrapped, "name", { value: original.name || name, configurable: true });
    try {
      Object.defineProperty(holder, name, { ...descriptor, value: wrapped });
    } catch (_) {
      try { receiver[name] = wrapped; } catch (_) { /* read-only */ }
    }
  }

  function patchObject(object, label = "") {
    if (!isPatchableValue(object)) return;
    if (patchedObjects.has(object)) return;
    patchedObjects.add(object);
    if (isObject(object) && !isBuiltinRuntimeObject(object)) contextList.add(object);

    const holders = [];
    if (typeof object === "function" && object.prototype && isSafePrototype(object.prototype)) {
      holders[holders.length] = [object.prototype, object.prototype];
    }
    if (isObject(object) && !isBuiltinRuntimeObject(object)) {
      holders[holders.length] = [object, object];
      const proto = Object.getPrototypeOf(object);
      if (isSafePrototype(proto)) holders[holders.length] = [proto, object];
    }
    for (let holderIndex = 0; holderIndex < holders.length; holderIndex += 1) {
      const holder = holders[holderIndex][0];
      const receiver = holders[holderIndex][1];
      let names = [];
      try { names = Object.getOwnPropertyNames(holder); } catch (_) { names = []; }
      for (let nameIndex = 0; nameIndex < names.length; nameIndex += 1) {
        patchMethod(holder, receiver, names[nameIndex], label);
      }
    }
  }

  function scanGlobals() {
    const candidates = [];
    for (const registered of window.__cuddleV8Contexts || []) {
      if (isPatchableValue(registered)) candidates[candidates.length] = [registered, "registered-context"];
    }
    let keys = [];
    try { keys = Object.getOwnPropertyNames(window); } catch (_) { keys = []; }
    for (let keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
      const key = keys[keyIndex];
      if (!shouldPatchObjectName(key)) continue;
      let value;
      try { value = window[key]; } catch (_) { continue; }
      if (isPatchableValue(value)) candidates[candidates.length] = [value, key];
    }
    for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex += 1) {
      const value = candidates[candidateIndex][0];
      const key = candidates[candidateIndex][1];
      patchObject(value, key);
      if (isObject(value) && !isBuiltinRuntimeObject(value)) {
        const children = safeOwnEntries(value);
        for (let childIndex = 0; childIndex < children.length; childIndex += 1) {
          const childKey = children[childIndex][0];
          const child = children[childIndex][1];
          if (shouldPatchObjectName(childKey) && isPatchableValue(child)) patchObject(child, `${key}.${childKey}`);
        }
      }
    }
  }

  function grantMeterReward(state, context, level) {
    switch (level) {
      case 0: addMulligans(state, 1); showMessage("Cuddle Meter: +1 mulligan"); return true;
      case 1: addJokers(state, 1); showMessage("Cuddle Meter: +1 Joker card"); return true;
      default: grantYellowHint(state, context); showMessage("Cuddle Meter: hint"); return true;
    }
  }

  function meterThreshold(state) {
    const base = currentDifficulty(state) === "easy" ? 10 : currentDifficulty(state) === "hard" ? 15 : 12;
    return Math.max(1, base - 2 * upgradeStack(state, "soft-meter"));
  }

  function patchBaseConfig(state) {
    const threshold = meterThreshold(state);
    const data = customState(state);
    // (The Cuddle Meter's threshold is cuddle-coach-expansion.js's alone: a
    // name match here used to overwrite its upgrade counter,
    // cuddleThresholdStacks, with the threshold itself.)

    const rowSlots = findNumberSlots(state, (key) => /unused.*row.*(?:base|value|cash|money|reward)|(?:base|value).*unused.*row/.test(key), 4);
    if (rowSlots.length) {
      data.flags.rowBaseFieldFound = true;
      for (const slot of rowSlots) {
        try { slot.owner[slot.key] = 3; } catch (_) { /* read-only config */ }
      }
    }
    const mulliganSlots = findNumberSlots(state, (key) => /unused.*mulligan.*(?:base|value|cash|money|reward)|(?:base|value).*unused.*mulligan/.test(key), 4);
    if (mulliganSlots.length) {
      data.flags.mulliganBaseFieldFound = true;
      for (const slot of mulliganSlots) {
        try { slot.owner[slot.key] = 2; } catch (_) { /* read-only config */ }
      }
    }

    // Repeating intervals are disabled. The watcher gives one yellow hint at turn
    // 1 on Easy, turn 2 on Medium, and no automatic hint on Hard.
    setMatchingNumbers(state, (key) => /(?:auto|automatic).*hint.*(?:interval|every|frequency)|hint.*(?:interval|every|frequency)/.test(key), 0, 4);
  }

  function setQuestRerollsForStage(state) {
    const count = Math.min(1, upgradeStack(state, "quest-reroll-stage"));
    if (!count) return;
    let changed = setMatchingNumbers(state, (key) => /quest.*(?:reroll|replace|refresh).*(?:charge|count|left)|(?:reroll|replace).*quest/.test(key), count, 4);
    if (!changed) customState(state).stage.questRerolls = count;
  }

  // Retired: there is only ever one quest at a time. Quest Cadence (the
  // engine's questCadence) adds quest guesses instead of a second slot.
  function ensureTwoConcurrentQuests(_state, _context) {}

  function stageStart(state, context, id) {
    const data = customState(state);
    if (Number(data.stage?.temporaryHandBonus || 0) > 0) {
      addHandSize(state, -Number(data.stage.temporaryHandBonus || 0), true);
    }
    restoreTemporaryCulls(state);
    const node = currentNode(state);
    const difficulty = currentDifficulty(state);
    data.stage = {
      id,
      guessCount: guessCount(state),
      hintGiven: false,
      falseLetters: [],
      randomQuestTurns: [],
      triggeredQuestTurns: [],
      payoutAdjusted: false,
      startMoney: moneySlot(state)?.value ?? 0,
      startRows: maxRows(state),
      startMulligans: remainingMulligans(state),
      yellowHints: [],
      greenHints: []
    };

    // Surprise Assignment copies (from before it was folded into Quest
    // Cadence) become Quest Cadence levels.
    const randomQuestStacks = upgradeStack(state, "random-quest");
    if (randomQuestStacks > 0 && state.upgrades && typeof state.upgrades === "object") {
      state.upgrades.questCadence = Math.min(3, Number(state.upgrades.questCadence || 0) + randomQuestStacks);
      addUpgradeStack(state, "random-quest", -randomQuestStacks);
    }

    setQuestRerollsForStage(state);
    ensureTwoConcurrentQuests(state, context);

    if (upgradeStack(state, "yellow-hint") > 0 && isWordStage(node) && !isBossNode(node)) grantYellowHint(state, context);
    if (upgradeStack(state, "green-hint") > 0 && isWordStage(node) && !isBossNode(node)) grantGreenHint(state, context);

    if (isBossNode(node) && upgradeStack(state, "boss-field-notes") > 0) {
      grantGreenHint(state, context);
      grantYellowHint(state, context);
    }

    if (data.flags.allThemesNext > 0 && isWordStage(node)) {
      revealAllThemes(state, context);
      data.flags.allThemesNext -= 1;
    }
    if (data.flags.yellowHintNext > 0 && isWordStage(node)) {
      grantYellowHint(state, context);
      data.flags.yellowHintNext -= 1;
    }
    if (data.flags.stageMulliganOne > 0 && isWordStage(node) && !isBossNode(node)) {
      addMulligans(state, 1);
      data.flags.stageMulliganOne -= 1;
    }
    if (data.flags.cullThreeStagesLeft > 0 && isWordStage(node) && !isBossNode(node)) {
      cullLetters(state, context, 3, 1);
      data.flags.cullThreeStagesLeft -= 1;
    }
    if (data.flags.handPlusOneStagesLeft > 0 && isWordStage(node) && !isBossNode(node)) {
      addHandSize(state, 1, true);
      data.stage.temporaryHandBonus = 1;
      data.flags.handPlusOneStagesLeft -= 1;
    }
    if (isBossNode(node)) {
      if (data.flags.bossMulligansThree > 0) { addMulligans(state, 3); data.flags.bossMulligansThree -= 1; }
      if (data.flags.bossMulligansTwo > 0) { addMulligans(state, 2); data.flags.bossMulligansTwo -= 1; }
      if (data.flags.bossCullFive > 0) { cullLetters(state, context, 5, 1); data.flags.bossCullFive -= 1; }
      if (data.flags.bossCullThree > 0) { cullLetters(state, context, 3, 1); data.flags.bossCullThree -= 1; }
    }

    // (Not in Educational, cuddle-easy-mode.js: its hand holds the answer's letters.)
    const educational = Boolean(window.CuddleEasyMode && window.CuddleEasyMode.isEasy(state));
    data.stage.freeYellowTurn = educational ? null : difficulty === "easy" ? 1 : difficulty === "medium" ? 2 : null;
    saveCustom(state);
  }

  function stageTurn(state, context, count) {
    const data = customState(state);
    if (!data?.stage) return;
    const target = data.stage.freeYellowTurn;
    if (target != null && !data.stage.hintGiven && count >= target) {
      grantYellowHint(state, context);
      data.stage.hintGiven = true;
    }
    if (upgradeStack(state, "false-letter") > 0 && count > data.stage.guessCount) {
      for (let index = data.stage.guessCount; index < count; index += 1) markOneIncorrectLetter(state);
    }
    for (const turn of data.stage.randomQuestTurns || []) {
      const key = String(turn);
      if (count >= turn && !data.stage.triggeredQuestTurns.includes(key)) {
        addQuest(state, context);
        data.stage.triggeredQuestTurns.push(key);
      }
    }
    data.stage.guessCount = count;
    ensureTwoConcurrentQuests(state, context);
    saveCustom(state);
  }

  function wiggleIfReady(state) {
    if (!upgradeStack(state, "hand-resonance")) return;
    const answer = answerWord(state);
    if (!answer || !canBuildWithHand(answer, state)) return;
    const data = customState(state);
    const signature = `${stageIdentity(state)}:${handLetters(state).join("")}`;
    if (data.stage.lastWiggle === signature) return;
    data.stage.lastWiggle = signature;
    const elements = document.querySelectorAll(".cuddle-hand, .cuddle-tile-hand, .tile-rack, .cuddle-keyboard, [data-cuddle-hand]");
    elements.forEach((element) => {
      element.classList.remove("cuddle-v8-hand-wiggle");
      void element.offsetWidth;
      element.classList.add("cuddle-v8-hand-wiggle");
      setTimeout(() => element.classList.remove("cuddle-v8-hand-wiggle"), 900);
    });
  }

  function isSolved(state) {
    const node = currentNode(state);
    for (const object of shallowObjects(state, 3)) {
      for (const [key, value] of safeOwnEntries(object)) {
        const normalized = norm(key);
        if (/solved|won|victory|completed/.test(normalized) && value === true) return true;
        if (/status|result|phase/.test(normalized) && typeof value === "string" && /won|solved|complete|victory/.test(norm(value))) return true;
      }
    }
    return Boolean(node?.completed && isWordStage(node));
  }

  function fallbackPayoutAdjustment(state) {
    // A Word Duel is not a solved word stage: its "won" phase used to read as
    // one here and trim the Duel's prize.
    if (state?.branchMap?.expandedDuel) return;
    const data = customState(state);
    if (!data?.stage || data.stage.payoutAdjusted || !isSolved(state)) return;
    const node = currentNode(state);
    if (!isWordStage(node) || isBossNode(node) || isDuelNode(node)) return;
    const used = Math.max(1, guessCount(state));
    const rows = Math.max(0, Number(data.stage.startRows || maxRows(state)) - used);
    const mulligans = Math.max(0, remainingMulligans(state));
    const rowDelta = data.flags.rowBaseFieldFound ? 0 : -7 * rows;
    const mulliganDelta = data.flags.mulliganBaseFieldFound ? 0 : -1 * mulligans;
    const delta = rowDelta + mulliganDelta;
    if (delta !== 0) addMoney(state, delta);
    data.stage.payoutAdjusted = true;
    data.stage.payoutDelta = delta;
    saveCustom(state);
  }

  // The base-config patch scans the whole state for a few named fields;
  // every ten seconds per state is plenty.
  const configPatchedAt = new WeakMap();
  const CONFIG_PATCH_MS = 10000;

  function tickContext(context, state) {
    const data = customState(state);
    const now = Date.now();
    if (!(now - (configPatchedAt.get(state) || 0) < CONFIG_PATCH_MS)) {
      configPatchedAt.set(state, now);
      patchBaseConfig(state);
    }
    patchRoute(state);

    const id = stageIdentity(state);
    if (data.stage && sameStageRenamed(data.stage.id, id)) data.stage.id = id;
    if (data.stage?.id !== id) stageStart(state, context, id);
    const count = guessCount(state);
    if (count !== data.stage.guessCount) stageTurn(state, context, count);
    wiggleIfReady(state);
    fallbackPayoutAdjustment(state);
  }

  // Each distinct game state is ticked once, however many contexts (patched
  // objects, wrapped callers) lead to it -- the list of contexts grows with
  // every global the economy wraps, and ticking every one of them, each
  // re-scanning all the others for the pouch button, slowed the game down.
  // Only a run's own state is ticked. The contexts include every global the
  // economy wraps (other modules' exports, config tables); scoring those as
  // states ticked some 25 objects four times a second, each with several
  // deep scans -- most of the game's idle CPU on a phone -- and let the
  // money patches reach config numbers named like money.
  function isRunState(state) {
    return isObject(state) && Array.isArray(state.hand) && typeof state.status === "string" && "runId" in state;
  }

  function tick() {
    const seen = new Set();
    const live = [];
    for (const context of [...contextList]) {
      let state = null;
      try { state = findState(context, []); } catch (_) { state = null; }
      if (!state || seen.has(state) || !isRunState(state) || stateScore(state) < 3) continue;
      seen.add(state);
      live.push([context, state]);
    }
    live.sort((a, b) => stateScore(b[1]) - stateScore(a[1]));
    tickStates = live;
    try {
      for (const [context, state] of live) {
        try { tickContext(context, state); } catch (error) { console.debug("[Cuddle Economy v8] tick skipped", error); }
      }
      try { renderPouchButton(); } catch (error) { console.debug("[Cuddle Economy v8] pouch skipped", error); }
    } finally {
      tickStates = null;
    }
  }

  // The two places a reward is offered: the between-round reward choice
  // (cuddle-ui's .cuddle-choice buttons, which carry data-upgrade-key) and
  // the shop grid (cuddle-campaign.js's .cuddle-shop-item). Both are keyed
  // off their data attribute rather than their class, because the branch
  // map reuses .cuddle-choice for map nodes, which are not rewards.
  const REWARD_CARD_SELECTOR = "[data-upgrade-key], .cuddle-shop-item[data-shop-item-id]";

  // The three pools this module rolls from are common/rare/legendary; what
  // the player sees on the card is the matching metal.
  const TIER_METAL = Object.freeze({
    [TIERS.COMMON]: "bronze",
    [TIERS.RARE]: "silver",
    [TIERS.EPIC]: "amethyst",
    [TIERS.LEGENDARY]: "gold"
  });

  function tierForCard(element) {
    // Both card shapes put the reward's display name in the first <strong>
    // -- .cuddle-choice directly inside the button, .cuddle-shop-item
    // inside .cuddle-shop-item-copy -- and the catalog is keyed by exactly
    // that name. (Matching on the card's whole textContent, as this used
    // to, never resolved: the text carries the description and price too,
    // so it never equalled a catalog key.)
    const title = element.querySelector("strong");
    const name = title?.textContent || "";
    if (!name) return { title: null, tier: "" };
    const tier = activeRarityClass(name) ||
      ORDINARY_TIER_BY_NAME.get(norm(name)) ||
      (LEGENDARY_BOSS_NAMES.has(norm(name)) ? TIERS.LEGENDARY : "");
    return { title, tier };
  }

  function clearCardTier(element) {
    const previous = element.dataset.cuddleV8Tier;
    if (!previous) return;
    element.classList.remove("cuddle-v8-rarity", `cuddle-v8-${previous}`);
    delete element.dataset.cuddleV8Tier;
    element.querySelector(".cuddle-v8-rarity-badge")?.remove();
  }

  // Category + level theming (separate from the tier badge above): what
  // KIND of reward a card is, and how many of it the run already has.
  // Matches by display name too, same as tierForCard, and deliberately
  // never touches the <strong>/<b> title node itself -- tierForCard reads
  // that node's plain textContent afterward, so anything appended here
  // has to be a sibling, not a child.
  function themeTitleElement(element) {
    return element.classList.contains("cuddle-boss-reward")
      ? element.querySelector("b")
      : element.querySelector("strong");
  }

  function nodeForThemedCard(element) {
    const tree = window.CuddleSkillTree;
    const name = themeTitleElement(element)?.textContent || "";
    if (!tree || !name) return null;
    return tree.findNodeByName(name);
  }

  function clearRewardTheme(element) {
    const previous = element.dataset.cuddleV8Category;
    if (!previous) return;
    element.style.removeProperty("--cuddle-v8-category-color");
    const description = element.querySelector(":scope > small[data-cuddle-v8-original]");
    if (description) {
      description.textContent = description.dataset.cuddleV8Original;
      delete description.dataset.cuddleV8Original;
      description.classList.remove("cuddle-v8-level-text", "is-max-step");
    }
    element.classList.remove("cuddle-v8-themed", `cuddle-v8-cat-${previous}`);
    delete element.dataset.cuddleV8Category;
    delete element.dataset.cuddleV8Level;
    element.querySelector(":scope > .cuddle-v8-category-badge")?.remove();
    element.querySelector(":scope > .cuddle-v8-level-tag")?.remove();
    element.querySelector(":scope > .cuddle-v8-school-line")?.remove();
    element.querySelector(":scope > .cuddle-v8-school-tag")?.remove();
    element.querySelector(":scope > .cuddle-v8-tag-row")?.remove();
  }

  // The card's school: a small tag under the rarity pill, just its name.
  // A pick that would take the school up a rank makes the tag pulse; the
  // details (points, the rank's perk) are in its tooltip.
  function schoolLine(tree, node, game) {
    const school = node.school && tree.SCHOOLS ? tree.SCHOOLS[node.school] : null;
    if (!school) return null;
    // A calm first world keeps the schools for after its boss.
    if (window.CuddleFirstRun && window.CuddleFirstRun.schoolsHidden(game)) return null;
    const weight = (tree.TIER_WEIGHT && tree.TIER_WEIGHT[node.tier]) || 1;
    const line = document.createElement("span");
    line.className = "cuddle-v8-school-tag";
    line.style.setProperty("--school", school.color);
    line.textContent = school.label;
    let have = 0;
    try { have = Number(game && typeof tree.schoolPoints === "function" ? tree.schoolPoints(game)[node.school] : 0) || 0; } catch (_error) { have = 0; }
    const before = typeof tree.schoolRank === "function" ? tree.schoolRank(node.school, have) : 0;
    const after = typeof tree.schoolRank === "function" ? tree.schoolRank(node.school, have + weight) : 0;
    const note = after > before
      ? `Takes ${school.label} to rank ${["", "I", "II", "III"][after]}: ${school.perks[after - 1]}`
      : school.ranks[before]
        ? `+${weight} ${school.label} school point${weight === 1 ? "" : "s"} (a rarer badge gives more): ${have + weight} of ${school.ranks[before]} for rank ${["", "I", "II", "III"][before + 1]}`
        : `${school.label}: top rank`;
    if (after > before) {
      line.classList.add("is-rank-up");
      line.textContent = `${school.label} ↑`;
    }
    line.title = note;
    line.setAttribute("aria-label", note);
    return line;
  }

  // Shows the transition taking this card would make (e.g. "Lv 0 -> 1"),
  // not just the current count -- what a level number alone doesn't say
  // is whether this pick is your first copy or your last one before the
  // cap.
  // Every pick says which it is: a badge you don't have yet is "New badge",
  // one you have goes up a level ("Level 2 of 3").
  function formatLevelTag(current, maxLevel) {
    if (!(Number(current) >= 1)) return "New badge";
    if (Number(maxLevel) === 1) return "";
    const capped = Number.isFinite(maxLevel);
    const next = capped ? Math.min(current + 1, maxLevel) : current + 1;
    // The third level of a power is its big one (cuddle-skill-tree.js).
    return capped ? `Level ${next} of ${maxLevel}${next >= maxLevel && maxLevel >= 3 ? " ★" : ""}` : `Level ${next}`;
  }

  function decorateRewardTheme(root = document) {
    const tree = window.CuddleSkillTree;
    if (!tree) return;
    const elements = root.querySelectorAll?.(
      `${REWARD_CARD_SELECTOR}, .cuddle-choice[data-reward-id], .cuddle-boss-reward[data-reward-id]`
    ) || [];
    const game = window.CuddleRebalanceV5?.getActiveGame?.() || null;

    for (const element of elements) {
      const node = nodeForThemedCard(element);
      const category = node?.category ? tree.CATEGORIES[node.category] : null;
      const isBossReward = element.classList.contains("cuddle-boss-reward");

      if (!category) {
        clearRewardTheme(element);
        continue;
      }

      const level = typeof node.level === "function" ? tree.level(game, node) : null;
      const levelTagText = level === null ? "" : formatLevelTag(level, node.maxLevel);
      const stamp = `${node.category}:${levelTagText}`;
      if (element.dataset.cuddleV8Level === stamp) continue;

      clearRewardTheme(element);
      element.dataset.cuddleV8Category = node.category;
      element.dataset.cuddleV8Level = stamp;
      element.classList.add("cuddle-v8-themed", `cuddle-v8-cat-${node.category}`);
      // The card's edge wears its school's colour (the same colour as its
      // badge and the strip below), so one colour system runs through it.
      const schoolInfo = node.school && tree.SCHOOLS ? tree.SCHOOLS[node.school] : (tree.SCHOOLLESS || null);
      const edge = (schoolInfo && schoolInfo.color) || category.color;
      if (edge) element.style.setProperty("--cuddle-v8-category-color", edge);

      // A power with levels: the card says what this pick gives, not the
      // power's general description.
      const description = element.querySelector(":scope > small");
      if (!isBossReward && description && Array.isArray(node.levels) && node.levels.length && typeof tree.levelText === "function"
          && level !== null && level < node.levels.length) {
        description.dataset.cuddleV8Original = description.textContent;
        description.textContent = tree.levelText(node, level + 1);
        description.classList.add("cuddle-v8-level-text");
        if (node.maxLevel >= 3 && level + 1 === node.maxLevel) description.classList.add("is-max-step");
      } else if (!isBossReward && description && node.description && !(Array.isArray(node.levels) && node.levels.length)) {
        // A one-level power: the registry's short keyword text.
        description.dataset.cuddleV8Original = description.textContent;
        description.textContent = node.description;
        description.classList.add("cuddle-v8-level-text");
      }

      // (The type chip -- Points, Quests... -- is left off: the school
      // strip below already groups the card, and the card had too many
      // labels.)
      // The level tag and the school tag share one small row under the title.
      const line = !isBossReward || element.classList.contains("cuddle-choice") ? schoolLine(tree, node, game) : null;
      const row = document.createElement("span");
      row.className = "cuddle-v8-tag-row";
      if (!isBossReward && levelTagText) {
        const tag = document.createElement("span");
        tag.className = "cuddle-v8-level-tag";
        tag.textContent = levelTagText;
        row.append(tag);
      }
      if (line) row.append(line);
      if (row.childElementCount) {
        const title = themeTitleElement(element);
        if (title) title.insertAdjacentElement("afterend", row);
        else element.appendChild(row);
      }
    }
  }

  function decorateRewardCards(root = document) {
    const elements = root.querySelectorAll?.(REWARD_CARD_SELECTOR) || [];
    for (const element of elements) {
      const { tier } = tierForCard(element);
      const metal = TIER_METAL[tier];

      // Cards are recycled across a reward refresh and between rounds, so
      // one that no longer resolves to a tier has to lose the badge it was
      // carrying instead of advertising the previous reward's rarity.
      if (!metal) {
        clearCardTier(element);
        continue;
      }

      const badge = element.querySelector(".cuddle-v8-rarity-badge");
      if (element.dataset.cuddleV8Tier === tier && badge) continue;

      clearCardTier(element);
      element.dataset.cuddleV8Tier = tier;
      element.classList.add("cuddle-v8-rarity", `cuddle-v8-${tier}`);

      const chip = document.createElement("span");
      chip.className = "cuddle-v8-rarity-badge";
      // Tier name spelled out now (COMMON/RARE/LEGENDARY), not just implied
      // by color -- aria-label kept too so the metal ("bronze"/"silver"/
      // "gold") is still announced alongside the printed tier word.
      chip.textContent = tier;
      chip.setAttribute("role", "img");
      chip.setAttribute("aria-label", `${tier}, ${metal} rarity`);
      // Pinned to the card's own top-right corner via CSS (position:
      // absolute) rather than the reward name's position, so it reads as a
      // corner badge instead of another line of card copy.
      element.prepend(chip);
    }
  }

  const PAYOUT_CONTAINERS = ".reward-breakdown, .round-summary, .stage-summary, .payout-breakdown, .modal, [class*='summary']";

  function adjustPayoutText(root = document) {
    // Cheap check first: only a summary or modal that mentions an unused
    // row or mulligan for money is worth walking leaf by leaf (this runs
    // after every change on the page).
    const containers = root.querySelectorAll?.(PAYOUT_CONTAINERS) || [];
    let worth = false;
    for (const container of containers) {
      const text = container.textContent || "";
      if (text.indexOf("$") !== -1 && /unused/i.test(text)) { worth = true; break; }
    }
    if (!worth) return;
    const state = activeState();
    if (!state) return;
    const data = customState(state);
    let changed = false;
    const elements = root.querySelectorAll?.(".reward-breakdown *, .round-summary *, .stage-summary *, .payout-breakdown *, .modal *, [class*='summary'] *") || [];
    for (const element of elements) {
      if (adjustedPayoutNodes.has(element) || element.children.length) continue;
      const text = element.textContent || "";
      if (!/unused/i.test(text) || !/\$/.test(text)) continue;
      let countMatch = text.match(/(?:x|×)\s*(\d+)/i) || text.match(/(\d+)\s+unused/i);
      const count = countMatch ? Number(countMatch[1]) : 1;
      if (/row|guess/i.test(text)) {
        const hasUnitRate = /(?:x|×)\s*\$\s*\d+/i.test(text);
        element.textContent = text.replace(/\$\s*(\d+)/, (_, amount) => `$${Math.max(0, Number(amount) - (hasUnitRate ? 7 : 7 * count))}`);
        adjustedPayoutNodes.add(element);
        changed = true;
      } else if (/mulligan/i.test(text)) {
        const hasUnitRate = /(?:x|×)\s*\$\s*\d+/i.test(text);
        element.textContent = text.replace(/\$\s*(\d+)/, (_, amount) => `$${Math.max(0, Number(amount) - (hasUnitRate ? 1 : count))}`);
        adjustedPayoutNodes.add(element);
        changed = true;
      }
    }
    // Saved only when something was adjusted, not on every sweep.
    if (changed && data?.stage) saveCustom(state);
  }

  function adjustChallengeNotice(root = document) {
    const state = activeState();
    if (!state) return;
    const node = currentNode(state);
    if (!isChallengeNode(node)) return;
    const desired = Number(node?.challengeReward || node?.cashReward || node?.reward || 0);
    if (!desired) return;
    const elements = root.querySelectorAll?.(".toast, .notification, .modal *, .stage-result *, [class*='reward']") || [];
    for (const element of elements) {
      if (challengeNoticeNodes.has(element) || element.children.length) continue;
      const text = element.textContent || "";
      const match = text.match(/challenge[^$]*\+?\$(\d+)|\+?\$(\d+)[^a-z]*challenge/i);
      if (!match) continue;
      const old = Number(match[1] || match[2] || 0);
      if (old === desired) { challengeNoticeNodes.add(element); continue; }
      element.textContent = text.replace(/\+?\$\s*\d+/, `+$${desired}`);
      addMoney(state, desired - old);
      challengeNoticeNodes.add(element);
    }
  }

  // The three passes below take a root and run querySelectorAll on it, so
  // sweeping `document` already covers every node added in this batch --
  // and covers it better than a per-node pass did, since querySelectorAll
  // never matches the root element itself, so an added node that WAS a
  // reward card was missed by its own pass and only ever picked up by the
  // document sweep. The per-added-node loop that used to run here was
  // therefore redundant work on every mutation anywhere in the page.
  function runSweeps() {
    sweepFrame = 0;
    decorateRewardCards(document);
    decorateRewardTheme(document);
    adjustPayoutText(document);
    adjustChallengeNotice(document);
  }

  // Coalesce to one sweep per frame. This observer sees every DOM change
  // anywhere on the page -- including a whole multiplayer match, which has
  // no Cuddle content at all -- and ran three whole-document
  // querySelectorAll passes for each batch, ~195 times over a single
  // scripted round. All three passes are idempotent (decorateRewardCards
  // checks for its own badge; the other two carry WeakSets of nodes they
  // have already rewritten), so running once per frame instead of once per
  // batch produces the same DOM one frame later at most.
  function onMutations() {
    if (sweepFrame) return;
    sweepFrame = requestAnimationFrame(runSweeps);
  }

  function installObserver() {
    if (observer || !document.documentElement) return;
    observer = new MutationObserver(onMutations);
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  // A "legendary:<id>" pick is a boss-grade reward: apply it with the game's
  // own _applyBossReward (every layer's boss-reward handling included); the
  // rest of chooseUpgrade -- recording it, clearing the offer, moving on --
  // runs as for any pick.
  function installLegendaryApply() {
    const Game = window.CuddleEngine?.CuddleGame || window.CuddleGame;
    const proto = Game && Game.prototype;
    if (!proto || typeof proto._applyUpgradeChoice !== "function" || proto._applyUpgradeChoice.__cuddleV8Legendary) return;
    const original = proto._applyUpgradeChoice;
    const wrapped = function applyUpgradeChoiceWithLegendary(choice) {
      const key = String(choice?.key || "");
      if (!key.startsWith("legendary:")) return original.apply(this, arguments);
      const rewardId = key.slice("legendary:".length);
      if (rewardId === "revealGreen") {
        // Fires once the next stage's answer exists (_beginRound).
        this.state.pendingPositionPeek = true;
        return { ok: true, message: "Position Peek: your next stage opens with one letter in its exact place." };
      }
      if (typeof this._applyBossReward !== "function") return { ok: false, error: "That reward is unavailable." };
      const message = this._applyBossReward(rewardId);
      return { ok: true, message: message || `${choice.title || "Legendary reward"} acquired.` };
    };
    wrapped.__cuddleV8Legendary = true;
    proto._applyUpgradeChoice = wrapped;
  }

  // Every card on a reward screen shares one rarity. Later layers top an
  // offer back up (after removing duplicates or, on a refresh, the cards
  // just shown) from the whole pool, and that filler could be any rarity --
  // so this runs last and swaps any off-rarity card for an unused one of
  // the offer's rarity, or drops it when there is none (never below 3).
  function choiceTier(choice) {
    if (!isObject(choice)) return "";
    const marked = choice.__cuddleV8OfferTier || choice.__cuddleV8Tier;
    if (marked) return marked;
    const name = norm(getName(choice));
    return ORDINARY_TIER_BY_NAME.get(name) || (LEGENDARY_BOSS_NAMES.has(name) ? TIERS.LEGENDARY : "");
  }

  function sameTierOffer(game, choices, avoid) {
    if (!Array.isArray(choices) || choices.length < 2 || !game || !game.state) return choices;
    // A level-up screen (cuddle-reward-rhythm.js) offers badges you hold,
    // whatever their rarity.
    const rhythm = window.CuddleRewardRhythm;
    if (rhythm && rhythm.shown(game.state) === "level") return choices;
    const tiers = choices.map(choiceTier);
    const counts = {};
    tiers.forEach((tier) => { if (tier) counts[tier] = (counts[tier] || 0) + 1; });
    const known = Object.keys(counts);
    if (known.length <= 1 && tiers.every(Boolean)) return choices;
    // The offer's rarity: the economy marks it on the cards it chose;
    // otherwise the most common one.
    const target = choices.map((choice) => choice && choice.__cuddleV8OfferTier).find(Boolean)
      || known.sort((a, b) => counts[b] - counts[a])[0];
    if (!target) return choices;
    const used = new Set(choices.map((choice) => norm(getName(choice))));
    (avoid || []).forEach((name) => used.add(norm(name)));
    const spares = shuffle(liveCandidates(game, game.state)
      .filter((def) => def.__cuddleV8Tier === target && !used.has(norm(getName(def)))),
    `${seedKey(game.state)}:${stageIdentity(game.state)}:same-tier:${offerSalt(game)}`);
    const out = [];
    choices.forEach((choice, index) => {
      if (tiers[index] === target) { out.push(choice); return; }
      const spare = spares.shift();
      if (spare) {
        spare.__cuddleV8OfferTier = target;
        if (!spare.key) spare.key = getId(spare);
        out.push(spare);
      } else if (choices.length - (index + 1) + out.length < 3) {
        out.push(choice);
      }
    });
    return out;
  }

  function installSameTierOffers() {
    const proto = window.CuddleEngine && window.CuddleEngine.CuddleGame && window.CuddleEngine.CuddleGame.prototype;
    if (!proto || proto.__cuddleV8SameTier) return;
    proto.__cuddleV8SameTier = true;
    const baseGenerate = proto._generateUpgradeChoices;
    if (typeof baseGenerate === "function") {
      proto._generateUpgradeChoices = function generateSameTierChoices(...args) {
        const result = baseGenerate.apply(this, args);
        return Array.isArray(result) ? sameTierOffer(this, result) : result;
      };
    }
    const baseRefresh = proto.refreshUpgradeChoices;
    if (typeof baseRefresh === "function") {
      proto.refreshUpgradeChoices = function refreshSameTierChoices(...args) {
        const shown = (Array.isArray(this.state?.upgradeChoices) ? this.state.upgradeChoices : []).map(getName);
        const result = baseRefresh.apply(this, args);
        if (result && result.ok !== false && Array.isArray(this.state?.upgradeChoices)) {
          this.state.upgradeChoices = sameTierOffer(this, this.state.upgradeChoices, shown);
        }
        return result;
      };
    }
  }

  function install() {
    if (window.CuddleEconomyRarityV8?.version === VERSION) return;
    installLegendaryApply();
    installSameTierOffers();
    const api = {
      version: VERSION,
      tiers: TIERS,
      defaultWeights: DEFAULT_WEIGHTS,
      boostedWeights: BOOSTED_WEIGHTS,
      shopWeights: SHOP_WEIGHTS,
      priceRanges: PRICE_RANGES,
      challengeRanges: CHALLENGE_RANGES,
      scan: scanGlobals,
      tick,
      grantMeterReward,
      openPouch: openPouchDialog,
      // How many copies of a stacking reward the run holds (e.g.
      // "alphabet-compass"); read by layers that act on those stacks.
      stack: (state, key) => upgradeStack(state, key),
      // The shop's permanent shelf: `count` different rewards from the whole
      // pool, any rarity, each priced at random within its rarity's range.
      // Plain data, so the stock survives a save; buying goes through the
      // game's own pick path (_grantUpgradeChoice).
      shopRewards(game, count, seedText) {
        primeCatalog(game);
        const state = game && game.state;
        if (!state) return [];
        const pool = liveCandidates(game, state)
          .filter((def) => TIER_ORDER.includes(def.__cuddleV8Tier) && def.__cuddleV8Tier !== TIERS.LEGENDARY);
        return shuffle(pool, String(seedText || "shop")).slice(0, count).map((def) => {
          const tier = def.__cuddleV8Tier;
          const id = getId(def);
          return {
            id,
            key: String(def.key || id),
            title: getName(def),
            description: String(def.description ?? def.desc ?? ""),
            icon: def.icon || "",
            tier,
            price: priceForTier(tier, `${seedText}:price:${id}`, id),
            __cuddleV8Effect: def.__cuddleV8Effect || null
          };
        });
      },
      // An Upgrade Pack (cuddle-packs.js): `commons` Commons (2 by default)
      // and one special per tier in `specialTiers` (a tier or a list), all
      // different. A tier with nothing left falls back to the next one down
      // (Legendary -> Epic -> Rare -> Common). Plain data like the shop's
      // stock; each card is granted through _grantUpgradeChoice.
      packRewards(game, specialTiers, seedText, commons = 2) {
        primeCatalog(game);
        const state = game && game.state;
        if (!state) return [];
        const seed = String(seedText || "pack");
        const pool = liveCandidates(game, state);
        const plain = (def, tier) => {
          const id = getId(def);
          return {
            id,
            key: String(def.key || id),
            title: getName(def),
            description: String(def.description ?? def.desc ?? ""),
            icon: def.icon || "",
            tier,
            __cuddleV8Effect: def.__cuddleV8Effect || null
          };
        };
        const taken = new Set();
        const draw = (tier, count, salt) => shuffle(pool.filter((def) => def.__cuddleV8Tier === tier && !taken.has(getId(def))), `${seed}:${salt}`)
          .slice(0, count)
          .map((def) => {
            taken.add(getId(def));
            return plain(def, tier);
          });
        const ladder = [TIERS.LEGENDARY, TIERS.EPIC, TIERS.RARE, TIERS.COMMON];
        const specials = [];
        (Array.isArray(specialTiers) ? specialTiers : [specialTiers]).forEach((tier, slot) => {
          let card = [];
          for (let index = Math.max(0, ladder.indexOf(tier)); index < ladder.length && !card.length; index += 1) {
            card = draw(ladder[index], 1, `special:${slot}:${ladder[index]}`);
          }
          specials.push(...card);
        });
        const commonCards = draw(TIERS.COMMON, Math.max(0, Number(commons) || 0), "common");
        return commonCards.concat(specials);
      },
      // The pick after a boss: `count` different Legendary rewards, the
      // only way to get one. Same plain shape as the shop's stock, so the
      // offer survives a save and picks through chooseUpgrade.
      // A reward offer with every card in one rarity (see sameTierOffer).
      sameTierOffer: (game, choices, avoid) => sameTierOffer(game, choices, avoid),
      // True when the run already holds this reward at its top level.
      isMaxed: (game, reward) => Boolean(game && reward) && isMaxedReward(typeof reward === "string" ? { title: reward } : reward, game, game.state),
      choiceTier: (choice) => choiceTier(choice),
      legendaryChoices(game, count, seedText) {
        primeCatalog(game);
        const state = game && game.state;
        if (!state) return [];
        // A legendary pick is always a badge you don't hold yet, never a
        // level-up of one you do (Clear Sight at "Level 2 of 2").
        const tree = window.CuddleSkillTree;
        const held = (def) => {
          try {
            const node = tree && (tree.findNode(getId(def)) || tree.findNodeByName(getName(def)));
            return Boolean(node && Number(tree.level(game, node)) > 0);
          } catch (_error) {
            return false;
          }
        };
        const pool = allOrdinaryCandidates(game, state).filter((def) => def.__cuddleV8Tier === TIERS.LEGENDARY && !held(def));
        return shuffle(pool, String(seedText || "legendary")).slice(0, count).map((def) => {
          const id = getId(def);
          return {
            id,
            key: String(def.key || id),
            title: getName(def),
            description: String(def.description ?? def.desc ?? ""),
            icon: def.icon || "",
            tier: TIERS.LEGENDARY,
            __cuddleV8Tier: TIERS.LEGENDARY,
            __cuddleV8OfferTier: TIERS.LEGENDARY,
            __cuddleV8Effect: def.__cuddleV8Effect || null
          };
        });
      },
      // Runs a pool reward's effect by its saved id (choice.__cuddleV8Effect).
      // A reward card's apply() function doesn't survive a save, so a run
      // reloaded on its reward screen picks through this instead.
      applyEffect(effectId, game) {
        const state = game && game.state;
        if (!state || !effectId) return undefined;
        const result = applyCustomEffect(String(effectId), state, game, null, game, [game]);
        saveCustom(state);
        return result;
      }
    };
    // This layer's own API is never one of the game objects it patches:
    // wrapping it turned shopRewards' list into a same-tier offer.
    patchedObjects.add(api);
    window.CuddleEconomyRarityV8 = api;
    scanGlobals();
    installObserver();
    // On game changes (cuddle-pulse.js) rather than a fast timer; new
    // globals appear while the page's layers install, so that scan is
    // quick at first and slow after.
    if (window.CuddlePulse) {
      window.CuddlePulse.on(tick, 3000);
      window.CuddlePulse.settle(scanGlobals, 1000, 10000, 20000);
    } else {
      scanTimer = window.setInterval(scanGlobals, 1000);
      tickTimer = window.setInterval(tick, 500);
    }
    window.addEventListener("beforeunload", () => {
      for (const context of contextList) {
        const state = findState(context, []);
        if (state) saveCustom(state);
      }
    });
    console.info(`[Cuddle Economy/Rarity v${VERSION}] installed`);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", install, { once: true });
  } else {
    install();
  }
})();
