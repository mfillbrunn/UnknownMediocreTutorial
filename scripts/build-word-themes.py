#!/usr/bin/env python3
"""Builds public/unstruck-media/word-themes.json for the test lab's Themes grid.

Every word gets 3 or 4 themes, broad to specific (a Codenames-like clue chain):
  level 1 and 2 from scripts/word-themes/taxonomy.txt (a fixed tree, so words
  share them), then one or two of the word's own: scripts/word-themes/words-*.txt
  lines are  word|code|level 3[|level 4].

Theme ids follow the tree (a level-3 theme is its own under each level 2), so a
narrower theme never holds more words than the one above it, and the game's
"broadest first" order is the tree's order.

  python3 scripts/build-word-themes.py         # writes the json, prints checks
"""
import glob, json, os, re, sys
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SRC = os.path.join(HERE, "word-themes")
OUT = os.path.join(ROOT, "public", "unstruck-media", "word-themes.json")

slug = lambda s: re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")

tax = {}
for line in open(os.path.join(SRC, "taxonomy.txt")):
    line = line.strip()
    if not line or line.startswith("#"):
        continue
    code, l1, l2 = [x.strip() for x in line.split("|")]
    tax[code] = (l1, l2)

# Left out of the grid: too obscure (skip.txt), or not on the Daily's list.
skip = set()
for line in open(os.path.join(SRC, "skip.txt")):
    if not line.startswith("#"):
        skip |= set(line.split())
daily = set(open(os.path.join(ROOT, "public/wordlists/daily-pick-words.txt")).read().split())
left_out = 0

themes, words, problems = {}, {}, []
for path in sorted(glob.glob(os.path.join(SRC, "words-*.txt"))):
    for n, line in enumerate(open(path), 1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        parts = [x.strip() for x in line.split("|")]
        word, code, own = parts[0].lower(), parts[1], [p for p in parts[2:] if p]
        where = f"{os.path.basename(path)}:{n}"
        if code not in tax:
            problems.append(f"{where} {word}: unknown code {code}")
            continue
        if not 1 <= len(own) <= 2:
            problems.append(f"{where} {word}: needs 1 or 2 own themes")
            continue
        if word in words:
            problems.append(f"{where} {word}: listed twice")
        # A theme mustn't give the word away (the word, or its first 4 letters, in it).
        for t in own:
            if word in t.lower() or re.search(rf"\b{re.escape(word[:4])}", t.lower()) and len(word) > 4 and word[:4] not in ("prot", "fore"):
                problems.append(f"{where} {word}: theme '{t}' gives it away")
        if word in skip or word not in daily:
            left_out += 1
            continue
        l1, l2 = tax[code]
        chain = [(slug(l1), l1), (code, l2)]
        for t in own:
            chain.append((f"{chain[-1][0]}/{slug(t)}", t))
        for tid, label in chain:
            themes[tid] = label
        words[word] = [tid for tid, _ in chain]

wanted = set()
for f in ("public/wordlists/daily-pick-words.txt",):
    wanted |= set(open(os.path.join(ROOT, f)).read().split())
missing = sorted(wanted - set(words) - skip)

json.dump({"themes": themes, "words": dict(sorted(words.items()))}, open(OUT, "w"), separators=(",", ":"))

size = Counter(t for ids in words.values() for t in ids)
print(f"{len(words)} words ({left_out} left out as obscure or not on the Daily's list), {len(themes)} themes -> {os.path.relpath(OUT, ROOT)}")
print("themes per word:", dict(sorted(Counter(len(v) for v in words.values()).items())))
print("daily words without themes:", len(missing), " ".join(missing[:40]))
lvl3 = [t for t in themes if t.count("/") == 1]
print("level-3 themes:", len(lvl3), "| shared by 2+ words:", sum(size[t] >= 2 for t in lvl3))
print("level-2 sizes (smallest):", sorted((size[c], c) for c in tax)[:8])
if problems:
    print(f"\n{len(problems)} problems:")
    print("\n".join(problems[:80]))
    sys.exit(1 if "--strict" in sys.argv else 0)
