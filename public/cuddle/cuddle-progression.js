// public/cuddle/cuddle-progression.js
//
// Two things that make a Cuddle run FEEL like it is going somewhere:
//
//   1. The stage-intro banner. When a stage begins, a banner sweeps in
//      under the header saying where you are (world, stage, what kind of
//      stop), what makes it harder or easier, and what it pays -- points in
//      green, money in gold, always in that order -- then whooshes away by
//      itself. It replaces the old dismiss-it-yourself toast at the bottom.
//
//   2. The badge page. Every reward the run picks up becomes a hexagon
//      badge -- its name and what it does in a few words -- in the order
//      it came; hover or tap one for its full card. Combos formed by two
//      badges sit in their own column. Picking something up opens the page
//      by itself and the new badge unlocks with a sparkle.
//
// Cuddle only. Everything here reads game state; the only writes are the
// banner's "already shown" marker, clearing the notices the banner takes
// over, and recording picks the older reward layers forgot to log (see
// installLedgerBackstop).
(function () {
  "use strict";

  const HOST_ID = "umtProgressHost";

  // ---------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function num(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function reducedMotion() {
    try {
      return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch (_error) {
      return false;
    }
  }

  function host() {
    let el = document.getElementById(HOST_ID);
    if (el) return el;
    const screen = document.getElementById("cuddleScreen");
    if (!screen) return null;
    el = document.createElement("div");
    el.id = HOST_ID;
    el.className = "umt-progress-host";
    screen.appendChild(el);
    return el;
  }

  function saveGame(game) {
    try {
      if (game && typeof game.save === "function") game.save();
    } catch (_error) {
      // A failed save only means the marker doesn't persist.
    }
  }

  function ledger(game) {
    const list = game && game.state && game.state.rewardBookHistory;
    return Array.isArray(list) ? list : [];
  }

  function difficultyOf(game) {
    const mega = game && game.state && (game.state.megaState || game.state.mega);
    return String((mega && mega.difficulty) || "hard");
  }

  // ---------------------------------------------------------------------
  // Badge model: the rewards this run has collected, in the order they
  // came, plus the combos they've formed
  // ---------------------------------------------------------------------

  // Bronze / silver / purple / gold, as on the reward cards' rarity badges.
  const TIER_STROKE = { common: "#c98a4b", rare: "#c6d0de", epic: "#b98cff", legendary: "#f6c956" };
  const TIER_NAME = { common: "Common", rare: "Rare", epic: "Epic", legendary: "Legendary" };
  const COMBO_COLOR = "#ff7ab8";

  // A badge wears its school's colour (schoolless ones a soft grey), so
  // the page reads as sorted by colour; its rarity tints the inner line.
  function schoolInfo(node) {
    const tree = window.CuddleSkillTree;
    const school = node && node.school && tree && tree.SCHOOLS ? tree.SCHOOLS[node.school] : null;
    return school || (tree && tree.SCHOOLLESS) || { label: "General", color: "#9d97b0" };
  }

  function badgeColor(node) {
    return node.kind === "combo" ? COMBO_COLOR : schoolInfo(node).color;
  }

  // What each badge does, in a few words.
  const SHORT = {
    extraMulligans: "+2 mulligans each stage",
    questRefreshes: "+1 reward refresh",
    questPoints: "+10 points per quest",
    questReroll: "Free quest reroll",
    mulliganSize: "Mulligans swap +1",
    cullOne: "Cuts rare letters (1, 2, then a vowel too)",
    categorySense: "+1 theme shown (all at level 3)",
    storybookStart: "+10 points per stage",
    wideChoice: "+1 reward choice",
    handSizeBoost: "+1 card in hand",
    mulliganValueBoost: "+1 per spare mulligan",
    earlySolveBoost: "+5 per spare guess",
    colourTrade: "Greens worth more",
    greyscale: "Greys worth more",
    rewardEcho: "Next badge at top level",
    greenCount: "Greens show count",
    "surprise-assignment": "+1 surprise quest",
    treasureMap: "+1 square a stage",
    bonusSquares: "Unlocks money and point squares",
    mulliganTiles: "Unlocks mulligan squares",
    jokerTiles: "Unlocks Joker squares",
    oracleTiles: "Unlocks oracle squares",
    rainyDay: "5% interest per stage",
    encore: "+25 every 3rd solve",
    vowelBounty: "+4 per vowel solved",
    doubleDown: "+35 on lucky guess",
    vowelLamp: "Shows the vowel count",
    echoFinder: "Shows repeat letters",
    treasureHunter: "Quick treasure solves +$30",
    patternLens: "Shows vowel pattern",
    mistakeShield: "First miss refunded",
    haggler: "Cheaper refreshes",
    lastLight: "Last letter revealed",
    autopilot: "AI plays every 3rd guess",
    yellowHint: "Reveals 1 letter",
    jokerCache: "2+ Joker cards in your deck",
    jokerCacheLarge: "A free Joker card every stage",
    "alphabet-compass": "Earlier / later hints",
    consonantSweep: "Rules out 2 consonants per guess",
    coachPossibleAnswers: "Shows answers left",
    coachMeterThreshold: "Cuddle Meter fills sooner",
    coachMeterReward: "Bigger meter reward",
    cullRare: "Cuts 3 rare letters",
    doubleMulligans: "Mulligans doubled",
    biggerMulligans: "Mulligans swap 5",
    freeVowelSweep: "2 free vowel tests",
    revealGreen: "Next stage: 1 letter",
    questDoublePick: "Pick 2 quest rewards",
    questCadence: "One more quest guess",
    questPersistReward: "Missed quests stay open",
    allThemesBoss: "All themes revealed",
    secondCup: "1 rescue guess per run",
    cleanSlate: "Skips level up a badge",
    ascetic: "x1.6 with ≤5 non-Restraint badges, x1.3 with ≤10",
    questMastery: "Quest rewards one step bigger",
    overtime: "One More Guess quest reward",
    questClue: "Clue quest reward",
    questSatchel: "Quest brings a letter",
    jokerLens: "Joker shows its letter",
    questChain: "Quests chain on",
    blackMarket: "$50 for a random badge",
    treasureChest: "A free pack, bigger each level",
    goldenOpener: "Opener yellows turn green",
  };

  // Reward ids come in a few spellings across the add-on layers
  // ("umtRainyDay" for the catalogue's "rainyDay"); fold them together.
  function canonicalId(id) {
    const raw = String(id || "");
    const stripped = raw.replace(/^umt(?=[A-Z])/, "");
    return stripped ? stripped.charAt(0).toLowerCase() + stripped.slice(1) : raw;
  }

  function resolveCatalogueNode(tree, id, title) {
    if (!tree) return null;
    return tree.findNode(id)
      || tree.findNode(canonicalId(id))
      || (title ? tree.findNodeByName(title) : null)
      || null;
  }

  function shortText(node) {
    // A power with levels says what its current level does.
    const tree = window.CuddleSkillTree;
    if (Array.isArray(node.short) && node.short.length && node.level > 0) {
      return node.short[Math.min(node.short.length, node.level) - 1];
    }
    if (Array.isArray(node.levels) && node.levels.length && node.level > 0 && tree && typeof tree.levelText === "function") {
      return tree.levelText(node, node.level).replace(/\.$/, "");
    }
    if (SHORT[node.id]) return SHORT[node.id];
    if (SHORT[canonicalId(node.id)]) return SHORT[canonicalId(node.id)];
    const text = String(node.description || "").split(/(?<=\.)\s/)[0].replace(/\.$/, "");
    return text.length > 44 ? `${text.slice(0, 42).replace(/\s+\S*$/, "")}…` : text;
  }

  function comboEffect(combo) {
    const listed = window.CuddleSynergies && Array.isArray(window.CuddleSynergies.combos)
      ? window.CuddleSynergies.combos.find((item) => item.id === combo.id) : null;
    if (listed && listed.effect) return listed.effect;
    const text = String(combo.description || "");
    return text.includes(": ") ? text.slice(text.indexOf(": ") + 2) : text;
  }

  const TIER_RANK = { legendary: 0, epic: 1, rare: 2, common: 3 };
  function sortBySchool(nodes) {
    const tree = window.CuddleSkillTree;
    const order = tree && Array.isArray(tree.SCHOOL_ORDER) ? tree.SCHOOL_ORDER : [];
    const rank = (node) => {
      const index = order.indexOf(node.school);
      return index === -1 ? order.length : index;
    };
    return nodes.slice().sort((a, b) => rank(a) - rank(b)
      || (TIER_RANK[a.tier] ?? 4) - (TIER_RANK[b.tier] ?? 4)
      || String(a.title).localeCompare(String(b.title)));
  }

  // Rarest first (legendary, epic, rare, common), then by school.
  function sortByRarity(nodes) {
    const tree = window.CuddleSkillTree;
    const order = tree && Array.isArray(tree.SCHOOL_ORDER) ? tree.SCHOOL_ORDER : [];
    const school = (node) => {
      const index = order.indexOf(node.school);
      return index === -1 ? order.length : index;
    };
    return nodes.slice().sort((a, b) => (TIER_RANK[a.tier] ?? 4) - (TIER_RANK[b.tier] ?? 4)
      || school(a) - school(b)
      || String(a.title).localeCompare(String(b.title)));
  }

  // The badge page's order, remembered per player: "school" or "rarity".
  const SORT_KEY = "umt-cuddle-badge-sort";
  function badgeSort() {
    try { return window.localStorage.getItem(SORT_KEY) === "rarity" ? "rarity" : "school"; } catch (_error) { return "school"; }
  }
  function setBadgeSort(value) {
    try { window.localStorage.setItem(SORT_KEY, value === "rarity" ? "rarity" : "school"); } catch (_error) { /* not kept */ }
  }

  // The catalogue gives every reward its name, icon and wording; the run's
  // pick ledger says which ones this run has and in what order.
  function buildModel(game) {
    const tree = window.CuddleSkillTree;
    const nodes = new Map();
    const addNode = (base, extra) => {
      if (!base || nodes.has(base.id)) return nodes.get(base && base.id);
      const node = {
        id: base.id,
        title: base.title || base.id,
        icon: base.icon || "✦",
        tier: base.tier || "common",
        description: base.description || "",
        maxLevel: Number.isFinite(base.maxLevel) ? base.maxLevel : null,
        type: base.type || null,
        school: base.school || null,
        levels: Array.isArray(base.levels) ? base.levels.slice() : null,
        short: Array.isArray(base.short) ? base.short.slice() : null,
        requires: Array.isArray(base.requires) ? base.requires.slice() : null,
        kind: "upgrade",
        level: 0,
        picks: [],
        first: Infinity,
        ...extra
      };
      nodes.set(node.id, node);
      return node;
    };
    if (tree) {
      for (const branch of tree.BRANCHES) {
        for (const base of branch.nodes) {
          addNode(base, { kind: branch.id === "bossRewards" ? "boss" : branch.id === "synergyCombos" ? "combo" : "upgrade" });
        }
      }
    }
    ledger(game).forEach((entry, index) => {
      if (!entry) return;
      let node = resolveCatalogueNode(tree, entry.id, entry.title);
      node = node ? nodes.get(node.id) : null;
      if (!node) {
        node = nodes.get(entry.id) || addNode({ id: entry.id, title: entry.title, icon: entry.icon, description: entry.description },
          { kind: entry.kind === "boss" ? "boss" : "upgrade" });
      }
      node.level += 1;
      node.first = Math.min(node.first, index);
      node.picks.push({ round: num(entry.round, 1), order: index });
    });
    // Sorted by school (so by colour), then rarity, then name.
    const collected = [...nodes.values()].filter((n) => n.kind !== "combo" && n.level > 0).sort((a, b) => a.first - b.first);
    const badges = badgeSort() === "rarity" ? sortByRarity(collected) : sortBySchool(collected);
    // A combo is earned once both of its halves are; it joins the list at
    // the moment the second half arrived.
    const synergies = window.CuddleSynergies;
    const combos = [...nodes.values()].filter((n) => n.kind === "combo" && n.requires).map((combo) => {
      combo.halves = combo.requires.map((id) => nodes.get(id) || nodes.get(canonicalId(id))).filter(Boolean);
      let owned = combo.halves.length === combo.requires.length && combo.halves.every((n) => n.level > 0);
      if (!owned && synergies && typeof synergies.owns === "function") {
        try { owned = Boolean(synergies.owns(game, combo.id)); } catch (_error) { owned = false; }
      }
      combo.level = owned ? 1 : 0;
      combo.first = Math.max(...combo.halves.map((n) => n.first).filter(Number.isFinite), -1);
      return combo;
    }).filter((combo) => combo.level > 0).sort((a, b) => a.first - b.first);
    return { nodes, badges, combos };
  }

  // ---------------------------------------------------------------------
  // Badge page: collected badges in the order they came, combos beside
  // them, a card on hover or tap
  // ---------------------------------------------------------------------

  // A pointy-topped hexagon, a little taller than it is wide.
  const HEX = "M50 2 L96 28 L96 88 L50 114 L4 88 L4 28 Z";
  const HEX_INNER = "M50 9 L90 32 L90 84 L50 107 L10 84 L10 32 Z";

  // A badge's own icon (cuddle-badge-art.js) where it has one, else its
  // emoji drawn by the shared icon set.
  function iconMarkup(icon, id) {
    const art = window.CuddleBadgeArt;
    if (id && art && art.has(id)) return art.img(id);
    const text = String(icon || "✦");
    const Icons = window.CuddleIcons;
    if (Icons && Icons.hasEmoji(text)) return Icons.svg(text);
    return `<span class="umt-bd-glyph">${esc(text)}</span>`;
  }

  function sparkles() {
    return `<span class="umt-bd-sparks" aria-hidden="true">${Array.from({ length: 8 }, (_, i) => `<i style="--a:${i * 45}deg;--d:${(i % 2) * 70}ms"></i>`).join("")}</span>`;
  }

  // Several badges at once (an Upgrade Pack's three cards) unlock one after
  // another, in the order they were picked: each fresh badge's --step
  // delays its unlock by that many beats (cuddle-progression.css), and
  // openTree moves the view and the card along with it.
  const REVEAL_BEAT = 1600;

  function revealSteps(fresh, model) {
    const steps = new Map();
    const order = [...fresh].filter((id) => !(model.nodes.get(id) && model.nodes.get(id).kind === "combo"));
    order.forEach((id, index) => steps.set(id, index));
    // Combos (and the two badges that form them) follow the last badge.
    const last = Math.max(0, order.length - 1);
    [...fresh].filter((id) => !steps.has(id)).forEach((id) => steps.set(id, last));
    return steps;
  }

  function badgeMarkup(node, fresh, linking, steps) {
    const color = badgeColor(node);
    const tier = TIER_STROKE[node.tier] || TIER_STROKE.common;
    const level = node.maxLevel && node.maxLevel > 1
      ? `<span class="umt-bd-level">${node.level}/${node.maxLevel}</span>`
      : node.level > 1 ? `<span class="umt-bd-level">×${node.level}</span>`
        : node.kind !== "combo" && node.maxLevel === 1 && node.level >= 1 ? `<span class="umt-bd-level is-once">Max</span>` : "";
    const classes = ["umt-bd-badge", node.kind === "combo" ? "is-combo" : "", fresh.has(node.id) ? "is-new" : "", linking.has(node.id) ? "is-linking" : ""].filter(Boolean).join(" ");
    const step = steps && steps.has(node.id) ? steps.get(node.id) : linking.has(node.id) && steps && steps.size ? Math.max(...steps.values()) : 0;
    return `<button type="button" class="${classes}" data-umt-badge="${esc(node.id)}" style="--t:${color};--tier:${tier}${step ? `;--step:${step}` : ""}"`
      + ` aria-label="${esc(node.title)}${node.kind === "combo" ? " (combo)" : ""}. ${esc(shortText(node))}.">`
      + `<svg class="umt-bd-hex" viewBox="0 0 100 116" aria-hidden="true"><path class="umt-bd-hex-fill" d="${HEX}"/><path class="umt-bd-hex-line" d="${HEX_INNER}"/></svg>`
      + `<span class="umt-bd-face"><span class="umt-bd-icon" aria-hidden="true">${iconMarkup(node.icon, node.id)}</span>`
      + `<strong class="umt-bd-name">${esc(node.title)}</strong>`
      + (node.kind === "combo" ? "" : `<small class="umt-bd-short">${esc(shortText(node))}</small>`)
      + `</span>${level}${sparkles()}</button>`;
  }

  function schoolLabel(node) {
    const tree = window.CuddleSkillTree;
    const school = node && node.school && tree && tree.SCHOOLS ? tree.SCHOOLS[node.school] : null;
    if (!school) return "";
    // What this badge adds to its school right now: its tier's weight for
    // every level held (a level-1 rare gives +2, at level 2 +4).
    const weight = (tree.TIER_WEIGHT && tree.TIER_WEIGHT[node.tier]) || 1;
    const cap = Number.isFinite(node.maxLevel) && node.maxLevel > 0 ? node.maxLevel : 3;
    const points = weight * Math.min(cap, Math.max(1, num(node.level) || 1));
    return `+${points} ${school.label} school point${points === 1 ? "" : "s"}`;
  }

  function cardMarkup(model, node) {
    if (!node) return "";
    // Kept short on purpose: tier and school, then what the badge does at
    // the level held -- no type label, next-level preview or pick history.
    const tier = node.kind === "combo" ? "Combo"
      : [TIER_NAME[node.tier] || "Common", schoolLabel(node), node.kind === "boss" ? "Boss reward" : ""].filter(Boolean).join(" · ");
    const color = badgeColor(node);
    const tree = window.CuddleSkillTree;
    const body = node.kind === "combo"
      ? `<p class="umt-bd-card-halves">${(node.halves || []).map((h) => esc(h.title)).join(" + ")}</p><p>${esc(comboEffect(node))}</p>`
      : Array.isArray(node.levels) && node.levels.length && tree
        ? `<p>${esc(tree.levelText(node, Math.max(1, node.level)))}</p>`
        : `<p>${esc(node.description)}</p>`;
    return `<div class="umt-bd-card-inner" style="--t:${color}">`
      + `<div class="umt-bd-card-head"><span class="umt-bd-card-icon" aria-hidden="true">${iconMarkup(node.icon, node.id)}</span>`
      + `<div><strong>${esc(node.title)}</strong><span class="umt-bd-card-tier">${esc(tier)}</span></div></div>`
      + body
      + `</div>`;
  }

  const view = {
    open: false,
    mode: "browse",
    freshIds: new Set(),
    reveal: null,
    game: null,
    lastFocus: null,
    cardId: null,
    cardPinned: false,
    schoolId: null
  };

  const NUMERAL = ["", "I", "II", "III"];

  // The school column: a crest per school you hold badges in, with how
  // many and its rank; tap one to see what its ranks give.
  function schoolsMarkup(game, model) {
    const tree = window.CuddleSkillTree;
    if (!tree || !tree.SCHOOLS) return "";
    // A calm first world keeps the schools for after its boss.
    if (window.CuddleFirstRun && window.CuddleFirstRun.schoolsHidden(game)) return "";
    const points = typeof tree.schoolPoints === "function" ? tree.schoolPoints(game) : {};
    const rows = tree.SCHOOL_ORDER.map((id) => {
      const info = tree.SCHOOLS[id];
      const count = model.badges.filter((node) => node.school === id).length;
      const have = num(points[id]);
      const rank = typeof tree.schoolRank === "function" ? tree.schoolRank(id, have) : 0;
      return { id, info, count, have, rank };
    }).filter((row) => row.count || row.have);
    if (!rows.length) return "";
    const open = rows.find((row) => row.id === view.schoolId) || null;
    const list = rows.map((row) => `<button type="button" class="umt-bd-school${open && open.id === row.id ? " is-open" : ""}" data-umt-school="${esc(row.id)}"`
      + ` style="--s:${row.info.color}" aria-expanded="${open && open.id === row.id ? "true" : "false"}"`
      + ` aria-label="${esc(row.info.label)}: ${row.count} badge${row.count === 1 ? "" : "s"}${row.rank ? `, rank ${NUMERAL[row.rank]}` : ""}">`
      + `<i class="umt-bd-school-tile" aria-hidden="true">${esc(row.info.mark || row.info.label.charAt(0))}</i>`
      + `<span class="umt-bd-school-name">${esc(row.info.label)}</span>`
      + `<b class="umt-bd-school-count">${row.count}</b>`
      + `<em class="umt-bd-school-rank">${row.rank ? NUMERAL[row.rank] : "–"}</em></button>`).join("");
    return `<div class="umt-bd-school-list">${list}</div>` + (open ? schoolDetail(open) : "");
  }

  function schoolDetail(row) {
    const ranks = Array.isArray(row.info.ranks) ? row.info.ranks : [];
    const next = ranks[row.rank];
    return `<div class="umt-bd-school-detail" style="--s:${row.info.color}">`
      + `<p class="umt-bd-school-head"><strong>${esc(row.info.label)}</strong></p>`
      + `<p class="umt-bd-school-blurb">${esc(row.info.blurb)}</p>`
      + `<p class="umt-bd-school-progress">${row.have} school points${next ? ` · ${next - row.have} more for rank ${NUMERAL[row.rank + 1]}` : " · top rank"}</p>`
      + `<ol class="umt-bd-school-perks">${(row.info.perks || []).map((perk, index) => `<li class="${index < row.rank ? "is-on" : ""}">`
        + `<b>${NUMERAL[index + 1]}</b><span>${esc(perk)}</span><small>${ranks[index]}</small></li>`).join("")}</ol>`
      + `<p class="umt-bd-school-note">Each badge level adds 1 (common), 2 (rare), 3 (epic) or 5 (legendary).</p></div>`;
  }

  function overlayMarkup(game) {
    const model = buildModel(game);
    const reveal = view.mode === "reveal" ? view.reveal : null;
    const fresh = view.freshIds || new Set();
    // A combo that just formed makes its two badges light up as it arrives.
    const linking = new Set();
    model.combos.filter((combo) => fresh.has(combo.id)).forEach((combo) => combo.halves.forEach((h) => linking.add(h.id)));
    const steps = revealSteps(fresh, model);
    // One grid, sorted by school (so by colour); the schools column on
    // the right counts them and explains each school's ranks.
    const grid = model.badges.length
      ? `<div class="umt-bd-grid">${model.badges.map((node) => badgeMarkup(node, fresh, linking, steps)).join("")}</div>`
      : `<p class="umt-bd-empty">No badges yet. Every reward you pick up lands here.</p>`;
    const schools = schoolsMarkup(game, model);
    const combos = model.combos.length
      ? `<h3>Combos</h3><div class="umt-bd-combo-list">${model.combos.map((node) => badgeMarkup(node, fresh, linking, steps)).join("")}</div>`
      : "";
    const side = schools || combos
      ? `<aside class="umt-bd-combos umt-bd-side" aria-label="Schools">${schools ? `<h3>Schools</h3>${schools}` : ""}${combos}</aside>`
      : "";
    return `<div class="umt-pt-overlay umt-bd-overlay${reveal ? " is-reveal" : ""}" role="dialog" aria-modal="true" aria-labelledby="umtPtTitle">`
      + `<div class="umt-pt-backdrop" data-umt-pt-close></div>`
      + `<section class="umt-pt-modal umt-bd-modal">`
      + `<header class="umt-pt-head"><div><h2 id="umtPtTitle">Badges</h2></div>`
      + `<span class="umt-pt-count">${model.badges.length}<small> badge${model.badges.length === 1 ? "" : "s"}</small></span>`
      + `<button type="button" class="umt-pt-close" data-umt-pt-close aria-label="Close badges">×</button></header>`
      + `<div class="umt-bd-body${side ? " has-combos" : ""}">`
      + `<section class="umt-bd-main" aria-label="Badges, sorted by ${badgeSort()}">`
      + (model.badges.length > 1 ? `<div class="umt-bd-sort" role="group" aria-label="Sort badges"><span>Sort</span>`
        + ["school", "rarity"].map((key) => `<button type="button" data-umt-sort="${key}" aria-pressed="${badgeSort() === key ? "true" : "false"}"`
          + ` class="${badgeSort() === key ? "is-on" : ""}">${key === "school" ? "By school" : "By rarity"}</button>`).join("")
        + `</div>` : "")
      + `${grid}</section>`
      + side
      + `</div>`
      + (reveal ? `<footer class="umt-pt-foot"><button type="button" class="umt-pt-continue" data-umt-pt-close>Continue</button></footer>` : "")
      + `<div class="umt-bd-card" role="tooltip" hidden></div>`
      + `</section></div>`;
  }

  function renderOverlay() {
    const el = host();
    if (!el) return;
    let layer = el.querySelector(":scope > .umt-pt-layer");
    if (!view.open) {
      if (layer) layer.remove();
      return;
    }
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "umt-pt-layer";
      el.appendChild(layer);
    }
    // The game re-renders around a pick; skip a redraw that would change
    // nothing, and redraw without replaying the unlock when one did.
    const markup = overlayMarkup(view.game);
    if (layer.umtMarkup === markup && layer.umtOpenId === view.openId) return;
    const settled = layer.umtOpenId === view.openId && Boolean(layer.umtMarkup);
    layer.innerHTML = markup;
    layer.umtMarkup = markup;
    layer.umtOpenId = view.openId;
    layer.classList.toggle("is-settled", settled);
    if (view.cardId) showCard(view.cardId, view.cardPinned);
  }

  // The card: one floating panel, placed beside whichever badge it's for.
  function showCard(id, pinned) {
    const layer = host() && host().querySelector(".umt-pt-layer");
    const card = layer && layer.querySelector(".umt-bd-card");
    const badge = layer && layer.querySelector(`[data-umt-badge="${CSS.escape(id)}"]`);
    if (!card || !badge) return;
    const model = buildModel(view.game);
    card.innerHTML = cardMarkup(model, model.nodes.get(id));
    card.hidden = false;
    view.cardId = id;
    view.cardPinned = Boolean(pinned);
    layer.querySelectorAll(".umt-bd-badge.is-active, .umt-bd-badge.is-half").forEach((el) => el.classList.remove("is-active", "is-half"));
    badge.classList.add("is-active");
    // Hovering a combo points out its two badges.
    const node = model.nodes.get(id);
    if (node && node.kind === "combo") {
      (node.halves || []).forEach((h) => {
        const half = layer.querySelector(`.umt-bd-main [data-umt-badge="${CSS.escape(h.id)}"]`);
        if (half) half.classList.add("is-half");
      });
    }
    const modal = layer.querySelector(".umt-bd-modal").getBoundingClientRect();
    const box = badge.getBoundingClientRect();
    const w = Math.min(300, modal.width - 24);
    card.style.width = `${w}px`;
    const h = card.offsetHeight;
    let left = box.left + box.width / 2 - w / 2;
    left = Math.max(modal.left + 12, Math.min(modal.right - w - 12, left));
    let top = box.top - h - 10;
    if (top < modal.top + 12) top = box.bottom + 10;
    if (top + h > modal.bottom - 12) top = Math.max(modal.top + 12, modal.bottom - h - 12);
    card.style.left = `${left - modal.left}px`;
    card.style.top = `${top - modal.top}px`;
  }

  function hideCard(force) {
    if (view.cardPinned && !force) return;
    const layer = host() && host().querySelector(".umt-pt-layer");
    const card = layer && layer.querySelector(".umt-bd-card");
    if (card) card.hidden = true;
    if (layer) layer.querySelectorAll(".umt-bd-badge.is-active, .umt-bd-badge.is-half").forEach((el) => el.classList.remove("is-active", "is-half"));
    view.cardId = null;
    view.cardPinned = false;
  }

  function openTree(game, options = {}) {
    if (!game || !game.state) return;
    view.game = game;
    view.open = true;
    view.mode = options.reveal ? "reveal" : "browse";
    view.reveal = options.reveal || null;
    view.freshIds = options.freshIds || new Set();
    view.cardId = null;
    view.cardPinned = false;
    view.lastFocus = document.activeElement;
    view.openId = (view.openId || 0) + 1;
    renderOverlay();
    revealTimers.forEach(clearTimeout);
    revealTimers = [];
    requestAnimationFrame(() => {
      const layer = host() && host().querySelector(".umt-pt-layer");
      const closeBtn = layer && layer.querySelector(options.reveal ? ".umt-pt-continue" : ".umt-pt-close");
      if (closeBtn) closeBtn.focus({ preventScroll: true });
      // Walk the fresh badges in order: bring each into view as it unlocks
      // and, when there are several, show its card before moving on.
      const model = buildModel(game);
      const order = [...revealSteps(view.freshIds, model).entries()]
        .filter(([id]) => !(model.nodes.get(id) && model.nodes.get(id).kind === "combo"))
        .sort((a, b) => a[1] - b[1]).map(([id]) => id);
      const openId = view.openId;
      const several = order.length > 1;
      const visit = (id) => {
        if (!view.open || view.openId !== openId) return;
        const live = host() && host().querySelector(".umt-pt-layer");
        const badge = live && live.querySelector(`.umt-bd-main [data-umt-badge="${CSS.escape(id)}"]`);
        if (!badge) return;
        // The last badge's card would cover this one as it unlocks.
        if (!view.cardPinned) hideCard();
        badge.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
        if (several) {
          revealTimers.push(setTimeout(() => {
            if (view.open && view.openId === openId && !view.cardPinned) showCard(id, false);
          }, 700));
        }
      };
      order.forEach((id, index) => {
        if (index === 0) visit(id);
        else if (!reducedMotion()) revealTimers.push(setTimeout(() => visit(id), index * REVEAL_BEAT));
      });
    });
  }

  let revealTimers = [];

  function closeTree() {
    if (!view.open) return;
    revealTimers.forEach(clearTimeout);
    revealTimers = [];
    view.open = false;
    view.reveal = null;
    view.freshIds = new Set();
    view.cardId = null;
    view.cardPinned = false;
    renderOverlay();
    if (view.lastFocus && typeof view.lastFocus.focus === "function" && document.contains(view.lastFocus)) {
      view.lastFocus.focus({ preventScroll: true });
    }
  }

  // ---------------------------------------------------------------------
  // Pick detection -> reveal
  // ---------------------------------------------------------------------

  const watch = { runId: null, ledgerLength: 0, comboOwned: new Set(), pending: null };

  function ownedComboIds(game) {
    const model = buildModel(game);
    return new Set(model.combos.filter((c) => c.level > 0).map((c) => c.id));
  }

  function checkForPicks(game) {
    const state = game && game.state;
    if (!state) return;
    const runId = state.runId || "run";
    const entries = ledger(game);
    if (watch.runId !== runId || entries.length < watch.ledgerLength) {
      // A different run (new, or loaded) -- whatever it already owns is not
      // news. Start watching from here.
      watch.runId = runId;
      watch.ledgerLength = entries.length;
      watch.comboOwned = ownedComboIds(game);
      return;
    }
    if (entries.length === watch.ledgerLength) return;
    // A boss reward lands while its cash-out is still counting up; hold the
    // reveal (the ledger stays unread) until Collect, instead of opening it
    // on top of the cash-out.
    if (payoutShowing(game)) return;
    // So does an Upgrade Pack on offer or being opened (cuddle-packs.js):
    // the pack shows its own cards, then the badges follow.
    if (state.umtPackOffer) return;
    // And an event's outcome screen (cuddle-expanded-stages.js).
    if (state.branchMap && state.branchMap.expandedEventResult) return;
    const fresh = entries.slice(watch.ledgerLength);
    const combosNow = ownedComboIds(game);
    const newComboIds = new Set([...combosNow].filter((id) => !watch.comboOwned.has(id)));
    watch.ledgerLength = entries.length;
    watch.comboOwned = combosNow;

    const tree = window.CuddleSkillTree;
    const freshIds = new Set(fresh.map((e) => {
      const cat = resolveCatalogueNode(tree, e.id, e.title);
      return cat ? cat.id : e.id;
    }));
    newComboIds.forEach((id) => freshIds.add(id));

    // The bottom toast used to announce a boss or starting-bonus reward;
    // the reveal does that now, so retire it rather than show both. The
    // same goes for a combo the reveal is about to animate.
    if (state.bossRewardNotice) {
      state.bossRewardNotice = null;
      saveGame(game);
      document.querySelectorAll("#cuddleRoot .cuddle-v3-toast.is-boss").forEach((el) => el.remove());
    }
    if (newComboIds.size && state.synergyNotice) {
      state.synergyNotice = null;
      saveGame(game);
      document.querySelectorAll("#cuddleRoot .cuddle-v3-toast.is-synergy").forEach((el) => el.remove());
    }

    // The badge was just seen on the card that was picked (or the pack,
    // or the event), so it isn't revealed again -- only a combo the pick
    // completed is news worth opening the badges for.
    if (!newComboIds.size) return;
    // Let the pick's own screen change settle first (a pick usually moves
    // the run straight on to the map).
    clearTimeout(watch.pending);
    watch.pending = setTimeout(() => {
      // One pick can land in the ledger more than once, a moment apart (a
      // reward applied twice). Fold that into the reveal already showing,
      // rather than opening it again -- which replayed its entrance.
      if (view.open && view.mode === "reveal" && view.reveal) {
        view.reveal.entries = view.reveal.entries.concat(fresh);
        newComboIds.forEach((id) => view.reveal.newComboIds.add(id));
        freshIds.forEach((id) => view.freshIds.add(id));
        renderOverlay();
        return;
      }
      openTree(game, { reveal: { entries: fresh, newComboIds }, freshIds });
    }, 260);
  }

  // Some reward layers apply a pick without writing it to the acquisition
  // ledger (the rebalance-v5 engines like Rainy Day, Wild Card). The tree
  // lights from that ledger, so record any successful chooseUpgrade that
  // left no trace. This file loads last, so this wraps the full chain.
  //
  // Other layers install on their own timers and some wrap chooseUpgrade
  // AFTER this runs, answering their own rewards without ever calling
  // through -- so this checks it is still the outermost wrapper, and wraps
  // again when it isn't (see the interval in install()).
  function installLedgerBackstop() {
    const Game = window.CuddleEngine && window.CuddleEngine.CuddleGame;
    if (!Game || !Game.prototype) return;
    const original = Game.prototype.chooseUpgrade;
    if (typeof original !== "function" || original.__umtProgressLedger) return;
    const wrapped = function chooseUpgradeWithLedger(choiceKey) {
      const state = this.state || {};
      const choices = Array.isArray(state.upgradeChoices) ? state.upgradeChoices : [];
      const choice = choices.find((item) => item && item.key === choiceKey) || null;
      const before = ledger(this).length;
      const result = original.apply(this, arguments);
      if (result && result.ok && choice && Array.isArray(this.state.rewardBookHistory)
          && this.state.rewardBookHistory.length === before) {
        this.state.rewardBookHistory.push({
          id: choice.id || "reward",
          icon: choice.icon || "✨",
          title: choice.title || "Reward",
          description: choice.description || "",
          kind: "round",
          round: num(this.state.round, 1)
        });
        saveGame(this);
      }
      return result;
    };
    Object.defineProperty(wrapped, "__umtProgressLedger", { value: true });
    Game.prototype.chooseUpgrade = wrapped;
  }

  // ---------------------------------------------------------------------
  // Stage start: a boss's entrance (no stage starts with a briefing)
  // ---------------------------------------------------------------------

  const banner = { timer: null, remaining: 0, startedAt: 0, el: null, moneyBaseline: null, runId: null };

  function roundToken(state) {
    return [state.runId || "run", state.roundIndex ?? state.round ?? "round", state.secret || ""].join(":");
  }

  function stageKey(state) {
    return `${roundToken(state)}:${state.boss ? state.boss.gate || state.boss.id || "boss" : "stage"}`;
  }

  function dismissBanner(immediate) {
    clearTimeout(banner.timer);
    banner.timer = null;
    const el = banner.el;
    banner.el = null;
    if (!el) return;
    if (immediate || reducedMotion()) {
      el.remove();
      return;
    }
    el.classList.add("is-leaving");
    setTimeout(() => el.remove(), 420);
  }

  function checkForStageStart(game) {
    const state = game && game.state;
    if (!state) return;
    const runId = state.runId || "run";
    if (state.status !== "playing") {
      // Anything gained between here and the next stage's first render
      // arrived "on arrival".
      banner.moneyBaseline = { runId, money: num(state.cuddleMoney) };
      if (banner.el && state.status !== "playing") dismissBanner(true);
      return;
    }
    if (state.roundIntroPending || num(state.guessesUsed) > 0 || (state.history || []).length) return;
    const key = stageKey(state);
    if (state.umtStageBannerKey === key) return;
    state.umtStageBannerKey = key;
    // No stage starts with a briefing: the map and the board already say
    // what it is. A boss still makes its entrance (cuddle-worlds.js). A
    // new curse, if any, keeps its own toast.
    if (!(state.boss && !state.boss.__umtSynthetic)) return;
    // Let every layer finish its own round-start work first.
    banner.pending = true;
    setTimeout(() => {
      if (!game.state || game.state.status !== "playing" || game.state.umtStageBannerKey !== key) {
        banner.pending = false;
        return;
      }
      saveGame(game);
      const boss = game.state.boss && !game.state.boss.__umtSynthetic ? game.state.boss : null;
      const worlds = window.CuddleWorlds;
      if (boss && worlds && typeof worlds.playBossEntrance === "function") {
        worlds.playBossEntrance({ game, boss, onDone: () => { banner.pending = false; } });
        return;
      }
      banner.pending = false;
    }, 140);
  }

  // ---------------------------------------------------------------------
  // Quest banner: when a quest turns up mid-stage, a small "Quest!" pill
  // swooshes in over the board and straight out again -- just the alert;
  // what the quest asks stays in the quest strip above the board.
  // It waits for the stage banner and any boss entrance to clear first.
  // ---------------------------------------------------------------------

  const questBanner = { el: null, timer: null, wait: null };

  function questKey(state, quest) {
    return `${stageKey(state)}|${num(state.guessesUsed)}|${quest.id}|${quest.description}`;
  }

  function dismissQuestBanner(immediate) {
    clearTimeout(questBanner.timer);
    questBanner.timer = null;
    const el = questBanner.el;
    questBanner.el = null;
    if (!el) return;
    if (immediate || reducedMotion()) {
      el.remove();
      return;
    }
    el.classList.add("is-leaving");
    setTimeout(() => el.remove(), 340);
  }

  // The quest's own row above the Submit row (cuddle-campaign.js) plays a
  // short arrival animation instead of the pill over the board. Four
  // styles to choose from, for now: ?questfx=1..4 in the address (kept in
  // this browser), or CuddleQuestFx.setVariant(n).
  //   1 Glow  -- the quest's border glows gold twice;
  //   2 Rise  -- it slides up into place, then glows once;
  //   3 Shine -- a light sweeps across it and the QUEST tag pops;
  //   4 Ping  -- only the QUEST tag pops, with a gold ring.
  const QUEST_FX_MS = 1800;
  const QUEST_FX_KEY = "umt-cuddle-quest-fx";
  const questFx = { at: 0 };

  function questVariant() {
    try {
      const fromUrl = Number(new URLSearchParams(window.location.search).get("questfx"));
      if (fromUrl >= 1 && fromUrl <= 4) localStorage.setItem(QUEST_FX_KEY, String(fromUrl));
      const kept = Number(localStorage.getItem(QUEST_FX_KEY));
      return kept >= 1 && kept <= 4 ? kept : 1;
    } catch (_error) {
      return 1;
    }
  }

  function liveQuestFx() {
    if (!questFx.at || reducedMotion()) return null;
    const elapsed = Date.now() - questFx.at;
    return elapsed < QUEST_FX_MS ? { variant: questVariant(), elapsed } : null;
  }

  function playQuestFx() {
    const dock = document.querySelector("#cuddleScreen .cuddle-quest-dock");
    if (!dock) return false;
    questFx.at = Date.now();
    if (reducedMotion()) return true;
    const variant = questVariant();
    dock.classList.remove("is-arriving", "qa-1", "qa-2", "qa-3", "qa-4");
    void dock.offsetWidth;
    dock.style.setProperty("--qa-at", "0ms");
    dock.classList.add("is-arriving", `qa-${variant}`);
    return true;
  }

  window.CuddleQuestFx = Object.freeze({
    live: liveQuestFx,
    play: playQuestFx,
    variant: questVariant,
    setVariant(n) {
      try { localStorage.setItem(QUEST_FX_KEY, String(Math.max(1, Math.min(4, Number(n) || 1)))); } catch (_error) { /* default */ }
    }
  });

  function showQuestBanner() {
    if (playQuestFx()) return;
    const el = host();
    if (!el) return;
    dismissQuestBanner(true);
    const wrap = document.createElement("div");
    wrap.className = "umt-quest-banner-wrap";
    const Icons = window.CuddleIcons;
    wrap.innerHTML = `<div class="umt-quest-banner" role="status" aria-live="polite">`
      + `<span class="umt-qb-icon" aria-hidden="true">${Icons ? Icons.svg("📜") : ""}</span>`
      + `<strong>Quest!</strong>`
      + `</div>`;
    el.appendChild(wrap);
    questBanner.el = wrap;
    wrap.firstElementChild.addEventListener("click", () => dismissQuestBanner(false));
    questBanner.timer = setTimeout(() => dismissQuestBanner(false), 1000);
  }

  function checkForQuest(game) {
    const state = game && game.state;
    if (!state || state.status !== "playing" || !state.activeQuest || state.roundIntroPending) {
      if (questBanner.el && (!state || state.status !== "playing")) dismissQuestBanner(true);
      return;
    }
    const quest = state.activeQuest;
    const key = questKey(state, quest);
    if (state.umtQuestBannerKey === key) return;
    // Let the stage banner and a boss entrance finish first.
    if (banner.el || banner.pending || document.querySelector(".umt-boss-entrance")) {
      clearTimeout(questBanner.wait);
      questBanner.wait = setTimeout(() => checkForQuest(game), 400);
      return;
    }
    state.umtQuestBannerKey = key;
    showQuestBanner();
  }

  // ---------------------------------------------------------------------
  // Entry points: map-header Badges button, render hook
  // ---------------------------------------------------------------------

  function decorateMapHeader(root, game) {
    const slot = root.querySelector(".cuddle-branch-shell .cuddle-header-side-right");
    if (!slot || slot.querySelector(".umt-pt-open")) return;
    const model = buildModel(game);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "umt-pt-open";
    button.dataset.umtPtOpen = "1";
    button.setAttribute("aria-label", `Open badges, ${model.badges.length} collected`);
    button.innerHTML = `<span aria-hidden="true">⬢</span><span class="umt-pt-open-label">Badges</span><b>${model.badges.length}</b>`;
    slot.appendChild(button);
  }

  // The play screen's header gets a small badge button too, so the badges
  // can be checked mid-stage (the same page the map's button opens).
  function decoratePlayHeader(root, game) {
    const slot = root.querySelector(".cuddle-shell:not(.cuddle-branch-shell) > .cuddle-header .cuddle-header-side-right");
    if (!slot) return;
    const count = buildModel(game).badges.length;
    let button = slot.querySelector(".umt-pt-mini");
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.className = "cuddle-icon-btn umt-pt-mini";
      button.dataset.umtPtOpen = "1";
      button.innerHTML = `<span aria-hidden="true">⬢</span><b></b>`;
      slot.insertBefore(button, slot.firstChild);
    }
    const label = `Open badges, ${count} collected`;
    if (button.getAttribute("aria-label") !== label) button.setAttribute("aria-label", label);
    const badge = button.querySelector("b");
    if (badge && badge.textContent !== String(count)) badge.textContent = String(count);
  }

  function payoutShowing(game) {
    const money = game && game.state && game.state.cuddleMoneyMode;
    return Boolean((money && money.pendingPayout && money.pendingPayout.id !== money.lastAnimatedPayoutId)
      || document.getElementById("cuddleMoneyPayoutOverlay")
      || (window.CuddleMoneyMode && typeof window.CuddleMoneyMode.payoutActive === "function"
        && window.CuddleMoneyMode.payoutActive()));
  }

  function syncPayoutHold(root, game) {
    // The cash-out only starts on the play screen (it needs the header).
    if (payoutShowing(game) && root.querySelector(".cuddle-header")) {
      view.payoutHold = true;
      view.payoutSeenAt = Date.now();
    }
    if (game.state.status === "playing" || game.state.status === "branchMap") view.payoutHold = false;
    root.classList.toggle("umt-payout-pending", Boolean(view.payoutHold));
    if (!view.payoutHold) return;
    // Never leave the reward screen hidden if the cash-out doesn't appear.
    clearTimeout(view.payoutCheck);
    view.payoutCheck = setTimeout(() => {
      if (!view.payoutHold || payoutShowing(game) || Date.now() - view.payoutSeenAt < 1500) return;
      view.payoutHold = false;
      root.classList.remove("umt-payout-pending");
    }, 1600);
  }

  function afterRender(root, game, landing) {
    if (!root) return;
    view.game = game || view.game;
    if (window.CuddleWorlds && typeof window.CuddleWorlds.applyTheme === "function") {
      window.CuddleWorlds.applyTheme(root, landing ? null : game);
    }
    if (landing || !game || !game.state) {
      dismissBanner(true);
      dismissQuestBanner(true);
      return;
    }
    // A solve renders the reward screen at once, but the cash-out is added a
    // frame or two later and fades in. Keep the reward screen hidden until
    // the cash-out has been collected so it doesn't flash first.
    // (A render can briefly wipe and replay the cash-out, so the hold lasts
    // until Collect is pressed, not just while the overlay is on screen.)
    syncPayoutHold(root, game);
    // A new run renders the map first and adds the Starting Bonus overlay
    // a frame or two later, so the map flashed before the choice appeared.
    // Keep the map hidden until the bonus has been chosen.
    const money = game.state.cuddleMoneyMode;
    root.classList.toggle("umt-starter-pending", Boolean(money && money.starterRewardPending
      && Array.isArray(money.starterRewardChoices) && money.starterRewardChoices.length));
    decorateMapHeader(root, game);
    decoratePlayHeader(root, game);
    checkForPicks(game);
    checkForStageStart(game);
    checkForQuest(game);
    if (view.open) renderOverlay();
  }

  function installRenderHook() {
    const campaign = window.CuddleCampaign;
    if (!campaign || campaign.__umtProgression) return false;
    const previous = campaign.afterRender;
    window.CuddleCampaign = Object.freeze(Object.assign({}, campaign, {
      __umtProgression: true,
      afterRender(root, game, landing) {
        if (typeof previous === "function") previous.call(this, root, game, landing);
        try {
          afterRender(root, game, landing);
        } catch (error) {
          console.warn("Cuddle progression: render hook failed.", error);
        }
      }
    }));
    return true;
  }

  function activeGame() {
    return view.game
      || (window.CuddleRebalanceV5 && typeof window.CuddleRebalanceV5.getActiveGame === "function" && window.CuddleRebalanceV5.getActiveGame())
      || (window.CuddleBranchMap && typeof window.CuddleBranchMap.getActiveGame === "function" && window.CuddleBranchMap.getActiveGame())
      || null;
  }

  function installEvents() {
    // Window capture runs before the cash-out's own document-level handler,
    // so the hold is released before the render it triggers.
    window.addEventListener("click", (event) => {
      if (event.target && event.target.closest && event.target.closest("[data-cuddle-money-action='collect-payout']")) {
        view.payoutHold = false;
      }
    }, true);
    // Capture phase, ahead of the game's own click handling.
    document.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      const open = target.closest("[data-umt-pt-open]");
      if (open) {
        const game = activeGame();
        if (game && game.state) {
          event.preventDefault();
          event.stopPropagation();
          openTree(game);
        }
        return;
      }
      if (!view.open) return;
      if (target.closest("[data-umt-pt-close]")) {
        event.preventDefault();
        closeTree();
        return;
      }
      // Sort the badges by school or by rarity.
      const sort = target.closest(".umt-pt-layer [data-umt-sort]");
      if (sort) {
        event.preventDefault();
        setBadgeSort(sort.dataset.umtSort);
        renderOverlay();
        return;
      }
      // Tap a school to see what its ranks give (again to fold it).
      const school = target.closest(".umt-pt-layer [data-umt-school]");
      if (school) {
        event.preventDefault();
        view.schoolId = view.schoolId === school.dataset.umtSchool ? null : school.dataset.umtSchool;
        renderOverlay();
        return;
      }
      // Tap a badge to pin its card open (tap it again, or anywhere else,
      // to let it go).
      const badge = target.closest(".umt-pt-layer [data-umt-badge]");
      if (badge) {
        event.preventDefault();
        const id = badge.dataset.umtBadge;
        if (view.cardPinned && view.cardId === id) hideCard(true);
        else showCard(id, true);
        return;
      }
      if (view.cardPinned && !target.closest(".umt-bd-card")) hideCard(true);
    }, true);

    // Hover (mouse) or keyboard focus shows a badge's card for as long as
    // the pointer or focus stays on it.
    document.addEventListener("pointerover", (event) => {
      if (!view.open || event.pointerType === "touch") return;
      const badge = event.target instanceof Element && event.target.closest(".umt-pt-layer [data-umt-badge]");
      if (badge && !view.cardPinned) showCard(badge.dataset.umtBadge, false);
    });
    document.addEventListener("pointerout", (event) => {
      if (!view.open || event.pointerType === "touch") return;
      const badge = event.target instanceof Element && event.target.closest(".umt-pt-layer [data-umt-badge]");
      const into = event.relatedTarget instanceof Element && event.relatedTarget.closest("[data-umt-badge]");
      if (badge && into !== badge) hideCard(false);
    });
    document.addEventListener("focusin", (event) => {
      const badge = view.open && event.target instanceof Element && event.target.closest(".umt-pt-layer [data-umt-badge]");
      if (badge && !view.cardPinned) showCard(badge.dataset.umtBadge, false);
    });
    document.addEventListener("focusout", (event) => {
      const badge = view.open && event.target instanceof Element && event.target.closest(".umt-pt-layer [data-umt-badge]");
      if (badge) hideCard(false);
    });

    document.addEventListener("keydown", (event) => {
      if (!view.open) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeTree();
        return;
      }
      // Keep typing inside the badge page from reaching the word-building keys.
      if (event.target instanceof Element && event.target.closest(".umt-pt-layer")) event.stopPropagation();
    }, true);
  }

  let attempts = 0;
  function install() {
    attempts += 1;
    const ready = window.CuddleEngine && window.CuddleEngine.CuddleGame && window.CuddleCampaign && window.CuddleSkillTree;
    if (!ready) {
      if (attempts < 200) setTimeout(install, 50);
      return;
    }
    installLedgerBackstop();
    if (!installRenderHook() && attempts < 200 && !(window.CuddleCampaign && window.CuddleCampaign.__umtProgression)) {
      setTimeout(install, 50);
      return;
    }
    // Other add-ons replace CuddleCampaign and wrap chooseUpgrade on their
    // own install timers; if one lands after this, hook the new one too.
    const rehook = () => {
      installRenderHook();
      installLedgerBackstop();
    };
    // Quick while the page's layers install, then slow.
    if (window.CuddlePulse) window.CuddlePulse.settle(rehook, 1000, 10000, 20000);
    else setInterval(rehook, 1000);
  }

  installEvents();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", install, { once: true });
  } else {
    install();
  }

  // Every badge the run collected (combos last), as display data for the
  // end screen.
  function badgeList(game) {
    try {
      const model = buildModel(game);
      return model.badges.concat(model.combos).map((node) => ({
        id: node.id,
        title: node.title,
        icon: iconMarkup(node.icon, node.id),
        color: badgeColor(node),
        kind: node.kind,
        level: node.level,
        maxLevel: node.maxLevel
      }));
    } catch (_error) {
      return [];
    }
  }

  window.CuddleProgression = Object.freeze({
    openTree: (game) => openTree(game || activeGame()),
    badgeList,
    closeTree,
    buildModel
  });
})();
