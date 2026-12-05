#!/usr/bin/env python3
# Draws the achievement badges (SVG) and writes them into
# public/client/daily-pick.js between the BADGE ART markers.
# Run: python3 scripts/gen-badges.py [--preview out.html]
import math, json
def star(cx, cy, ro, ri, k, rot=0):
    return " ".join(f"{cx + (ro if i % 2 == 0 else ri)*math.sin(math.pi*i/k + rot):.1f},{cy - (ro if i % 2 == 0 else ri)*math.cos(math.pi*i/k + rot):.1f}" for i in range(2*k))
FL = "M12 1 C14 6 19 9 19 15 C19 19.5 15.9 23 12 23 C8.1 23 5 19.5 5 15 C5 11 7.5 8.5 9 6 C9.5 9 10.5 10.5 11.5 11 C11 7.5 11 4 12 1 Z"
FI = "M12 11 C14 14 16 15.5 16 18 C16 20.5 14.2 22 12 22 C9.8 22 8 20.5 8 18 C8 15.5 10 14 12 11 Z"
BL = "M12 0.5 C14.5 5 18 7 17.5 12 C19 10.5 19.5 8.5 19.5 7 C22 10 23 13.5 23 16 C23 20 19 23.5 12 23.5 C5 23.5 1 20 1 16 C1 13 2.5 10 4.5 8 C4.5 10 5 11.5 6.5 12.5 C6 7.5 9 4 12 0.5 Z"
BM = "M12 7 C14 10.5 17 12 17 16.5 C17 20 15 22.5 12 22.5 C9 22.5 7 20 7 16.5 C7 13.5 9 11 10.5 9.5 C10.8 11.5 11.4 12.5 12.3 13 C11.8 11 11.5 9 12 7 Z"
# icons drawn centered on (32,32), about 34 px tall
def flame(s):
    return f'<g transform="translate({32-12*s:.2f} {32-12*s:.2f}) scale({s})"><path d="{FL}" fill="#ff7a2f"></path><path d="{FI}" fill="#ffd24d"></path></g>'
def blaze():
    s = 1.45
    return (f'<g transform="translate({32-12*s:.2f} {32-12*s:.2f}) scale({s})"><path d="{BL}" fill="#ff4a2a"></path><path d="{BM}" fill="#ff9a35"></path>'
            '<path d="M12 14.5 C13.5 16.5 14.5 17.5 14.5 19.3 C14.5 21 13.4 22 12 22 C10.6 22 9.5 21 9.5 19.3 C9.5 17.5 10.5 16.5 12 14.5 Z" fill="#ffe27a"></path></g>')
def bolt():
    return '<path d="M37 12 L20 35 H30 L26 52 L44 28 H34 L40 12 Z" fill="#ffd84a"></path><path d="M37 12 L28 24 H32 Z" fill="#fff4b8"></path>'
CLOUD = "M19 36 C14 36 11 32.5 11 28.5 C11 24.5 14 21.5 18 21.5 C19 16 23.5 12 29 12 C34.5 12 38.8 15.5 40 20.5 C41 20.2 42 20 43 20 C48.5 20 53 24 53 29 C53 33 50 36 46 36 Z"
def storm():
    return (f'<g transform="translate(32 32) scale(.92) translate(-32 -30)"><path d="{CLOUD}" fill="#d5dde8"></path><path d="M19 36 C15 36 12.5 33.5 12 30.5 C16 33 22 33 26 31 C32 34 40 34 46 31 C49 32 51 31.5 52.5 30.5 C51.5 33.8 49 36 46 36 Z" fill="#a9b6c8"></path>'
            '<path d="M33 36 L26 46 H31 L28 54 L37 43 H32 L36 36 Z" fill="#ffd84a"></path>'
            '<path d="M18 40 L15.5 46 M23 40 L20.5 46 M43 40 L40.5 46 M48 40 L45.5 46" stroke="#8fc3ff" fill="none" style="stroke-width: 2.6px; stroke-linecap: round"></path></g>')
def tornado():
    rows = [(14, 34), (18, 29), (22, 24), (26, 19), (30, 14.5), (34, 10.5), (38, 7), (42, 4.5)]
    out = []
    for i, (y, w) in enumerate(rows):
        x = 32 + math.sin(i*0.9)*2.2 + (i*0.6)
        out.append(f'<rect x="{x - w/2:.1f}" y="{y - 1.9:.1f}" width="{w:.1f}" height="3.8" rx="1.9" fill="{"#e6ebf2" if i % 2 == 0 else "#b8c3d2"}"></rect>')
    out.append('<rect x="31.5" y="44" width="5" height="3.6" rx="1.8" fill="#b8c3d2"></rect><circle cx="47" cy="22" r="1.8" fill="#9aa6b6"></circle><circle cx="16" cy="30" r="1.4" fill="#9aa6b6"></circle><path d="M45 34 l3 1.5 l-2 2 Z" fill="#9aa6b6"></path>')
    return f'<g transform="translate(0 2)">{"".join(out)}</g>'
def gorilla():
    return ('<circle cx="16.5" cy="31" r="4.5" fill="#2c2c30"></circle><circle cx="47.5" cy="31" r="4.5" fill="#2c2c30"></circle>'
      '<path d="M32 12 C42 12 47 18 47.5 27 C48 37 44 49 32 49 C20 49 16 37 16.5 27 C17 18 22 12 32 12 Z" fill="#3a3a40"></path>'
      '<path d="M32 13 C36 13 39 15 40 18 C37 17 34.5 16.5 32 16.5 C29.5 16.5 27 17 24 18 C25 15 28 13 32 13 Z" fill="#4b4b53"></path>'
      '<path d="M22 27 C22 23 26 21.5 28.5 23 C30 24 31 24.3 32 24.3 C33 24.3 34 24 35.5 23 C38 21.5 42 23 42 27 C42 29 41 30.5 41.5 33 C42.5 38 40 46 32 46 C24 46 21.5 38 22.5 33 C23 30.5 22 29 22 27 Z" fill="#9b8676"></path>'
      '<path d="M23 25.5 C26 23.3 29 23.6 31 25.2 M33 25.2 C35 23.6 38 23.3 41 25.5" stroke="#2c2c30" fill="none" style="stroke-width: 2.2px; stroke-linecap: round"></path>'
      '<circle cx="27.6" cy="28.4" r="1.7" fill="#1b1a18"></circle><circle cx="36.4" cy="28.4" r="1.7" fill="#1b1a18"></circle>'
      '<ellipse cx="32" cy="35.5" rx="5.4" ry="3.4" fill="#7c6a5c"></ellipse><circle cx="30" cy="35.6" r="1.1" fill="#2c2c30"></circle><circle cx="34" cy="35.6" r="1.1" fill="#2c2c30"></circle>'
      '<path d="M27.5 41 C30 42.5 34 42.5 36.5 41" stroke="#2c2c30" fill="none" style="stroke-width: 1.6px; stroke-linecap: round"></path>')
def crown():
    return ('<g transform="translate(32 33) scale(.66) translate(-32 -32)">'
      '<path d="M9 22 L20 34 L32 13 L44 34 L55 22 L51 53 H13 Z" fill="#ffd34d"></path>'
      '<path d="M32 13 L44 34 L55 22 L51 53 H32 Z" fill="#f1b92e"></path>'
      '<circle cx="9" cy="20" r="4.4" fill="#ffd34d"></circle><circle cx="32" cy="10.5" r="4.4" fill="#ffd34d"></circle><circle cx="55" cy="20" r="4.4" fill="#f1b92e"></circle>'
      '<rect x="13" y="42" width="38" height="7" fill="#e09a14"></rect>'
      '<circle cx="22" cy="45.5" r="2.6" fill="#e8413a"></circle><circle cx="32" cy="45.5" r="2.6" fill="#3f9be6"></circle><circle cx="42" cy="45.5" r="2.6" fill="#36b25a"></circle></g>')

INF = "M32 -1 C36 7 42 9 44 16 C46 12 46 8 45 5 C52 11 58 20 58 31 C58 46 47 56 32 56 C17 56 6 46 6 31 C6 23 9 17 13 13 C13 18 15 21 18 23 C17 13 23 6 32 -1 Z"
def inferno():
    return ('<path d="' + INF + '" fill="#ff3d1f"></path>'
      '<path d="M9 26 C4 22 3 16 4 11 C7 16 10 18 13 19 Z M55 26 C60 22 61 16 60 11 C57 16 54 18 51 19 Z" fill="#ff3d1f"></path>'
      '<path d="M32 14 C36 21 44 25 44 36 C44 45 39 51 32 51 C25 51 20 45 20 36 C20 29 24 25 27 21 C27.5 25 29 27.5 31 28.5 C30 23.5 30 19 32 14 Z" fill="#ff8c2a"></path>'
      '<path d="M32 30 C35 34 38 36.5 38 41 C38 45 35.5 48 32 48 C28.5 48 26 45 26 41 C26 36.5 29 34 32 30 Z" fill="#ffe066"></path>')
def bolt2():
    return '<path d="M44 -3 L14 37 H29 L21 67 L54 24 H38 L50 -3 Z" fill="#ffd84a"></path><path d="M44 -3 L28 19 H33 L50 -3 Z" fill="#fff4b8"></path>'
def gorilla2():
    return ('<circle cx="9" cy="30" r="6.5" fill="#2a2a2e"></circle><circle cx="55" cy="30" r="6.5" fill="#2a2a2e"></circle>'
      '<circle cx="9.5" cy="30" r="3" fill="#6b5b50"></circle><circle cx="54.5" cy="30" r="3" fill="#6b5b50"></circle>'
      '<path d="M32 -1 C47 -1 55 9 55 24 C55 42 47 58 32 58 C17 58 9 42 9 24 C9 9 17 -1 32 -1 Z" fill="#34343a"></path>'
      '<path d="M32 0 C39 0 44 3 46 8 C41 6 36 5.5 32 5.5 C28 5.5 23 6 18 8 C20 3 25 0 32 0 Z" fill="#4a4a52"></path>'
      '<path d="M15 25 C15 19 21 17 25 19 C28 20.5 30 21 32 21 C34 21 36 20.5 39 19 C43 17 49 19 49 25 C49 28 47.5 30 48 34 C49.5 43 45 55 32 55 C19 55 14.5 43 16 34 C16.5 30 15 28 15 25 Z" fill="#9b8676"></path>'
      '<path d="M15.5 20.5 L30 26.5 M48.5 20.5 L34 26.5" stroke="#1d1d21" fill="none" style="stroke-width: 4.2px; stroke-linecap: round"></path>'
      '<path d="M21.5 27.5 L28.5 29.5 L27 31.5 Z M42.5 27.5 L35.5 29.5 L37 31.5 Z" fill="#ffffff"></path>'
      '<circle cx="26.3" cy="30" r="1.6" fill="#c0281e"></circle><circle cx="37.7" cy="30" r="1.6" fill="#c0281e"></circle>'
      '<ellipse cx="32" cy="38" rx="7" ry="4.2" fill="#7c6a5c"></ellipse><ellipse cx="29.2" cy="38.3" rx="1.6" ry="1.2" fill="#1d1d21"></ellipse><ellipse cx="34.8" cy="38.3" rx="1.6" ry="1.2" fill="#1d1d21"></ellipse>'
      '<path d="M23.5 49 C25 44 39 44 40.5 49 C37 47.5 27 47.5 23.5 49 Z" fill="#1d1d21"></path>'
      '<path d="M25.5 47.4 L27.3 45.9 L28.4 47.2 M38.5 47.4 L36.7 45.9 L35.6 47.2" fill="#ffffff"></path>'
      '<path d="M26 47.5 L28 45.6 L29 47.3 Z M38 47.5 L36 45.6 L35 47.3 Z" fill="#f4efe6"></path>')
def tornado2():
    return f'<g transform="translate(32 33) scale(1.18) translate(-32 -32)">{tornado()}</g>'

#### END ICONS ####
import sys, os
def star_icon():
    pts = star(32, 33, 19, 8.2, 5)
    return (f'<polygon points="{pts}" fill="#b86a00" transform="translate(0 1.6)"></polygon>'
            f'<polygon points="{pts}" fill="url(#ub-go)" stroke="#fff3b0" stroke-width="1" stroke-linejoin="round"></polygon>'
            f'<polygon points="{star(32, 33, 9, 4, 5)}" fill="#fff6c8" opacity=".45"></polygon>')
def gamepad():
    return ('<path d="M18 22 H46 C53 22 57 28 58 36 C59 44 56 49 51.5 49 C47.5 49 45.5 45.5 43 42 H21 C18.5 45.5 16.5 49 12.5 49 C8 49 5 44 6 36 C7 28 11 22 18 22 Z" fill="#8e9aae"></path>'
            '<path d="M18 21 H46 C53 21 57 27 58 35 C59 43 56 47.5 51.5 47.5 C47.5 47.5 45.5 44 43 40.5 H21 C18.5 44 16.5 47.5 12.5 47.5 C8 47.5 5 43 6 35 C7 27 11 21 18 21 Z" fill="url(#ub-wh)"></path>'
            '<path d="M17 28.5 h4 v4 h4 v4 h-4 v4 h-4 v-4 h-4 v-4 h4 Z" fill="#2a3346"></path>'
            '<circle cx="45" cy="29.5" r="2.6" fill="#36b25a"></circle><circle cx="50.5" cy="34.5" r="2.6" fill="#e8413a"></circle>'
            '<circle cx="39.5" cy="34.5" r="2.6" fill="#3f9be6"></circle><circle cx="45" cy="39.5" r="2.6" fill="#f2b51d"></circle>')
def rocket():
    r = ('<path d="M26.5 41 C26.5 48.5 29.5 53 32 58 C34.5 53 37.5 48.5 37.5 41 Z" fill="url(#ub-fo)"></path>'
         '<path d="M29.3 41 C29.3 46.5 30.8 49.5 32 52.5 C33.2 49.5 34.7 46.5 34.7 41 Z" fill="url(#ub-fi)"></path>'
         '<path d="M23 29 L14.5 39.5 L16.5 44.5 L24 39.5 Z M41 29 L49.5 39.5 L47.5 44.5 L40 39.5 Z" fill="#d8323a"></path>'
         '<path d="M32 6 C40.5 12 43 23 41.5 39 H22.5 C21 23 23.5 12 32 6 Z" fill="url(#ub-wh)"></path>'
         '<path d="M32 6 C40.5 12 43 23 41.5 39 H36 C37 24 35.5 13 32 6 Z" fill="#c3cddb" opacity=".6"></path>'
         '<path d="M32 6 C36.2 9 38.6 12.6 39.8 16.5 H24.2 C25.4 12.6 27.8 9 32 6 Z" fill="#e8413a"></path>'
         '<circle cx="32" cy="24.5" r="5" fill="#2a3346"></circle><circle cx="32" cy="24.5" r="3.3" fill="#5ec8ff"></circle><circle cx="30.8" cy="23.3" r="1.1" fill="#ffffff"></circle>'
         '<rect x="25.5" y="38.5" width="13" height="3.4" rx="1.2" fill="#8e9aae"></rect>'
         '<path d="M32 30 V37" stroke="#d8323a" stroke-width="2.4" stroke-linecap="round"></path>')
    stars = '<circle cx="12" cy="18" r="1.3" fill="#ffffff"></circle><circle cx="50" cy="12" r="1" fill="#ffffff"></circle><circle cx="53" cy="46" r="1.2" fill="#ffffff"></circle><path d="M16 50 l1 2.2 2.2 1 -2.2 1 -1 2.2 -1 -2.2 -2.2 -1 2.2 -1 Z" fill="#fff6c8"></path>'
    return stars + f'<g transform="rotate(38 32 32) translate(0 1)">{r}</g>'
def recolor(icon):
    m = {"#ff7a2f": "url(#ub-fo)", "#ffd24d": "url(#ub-fi)", "#ff4a2a": "url(#ub-fo)", "#ff9a35": "url(#ub-fm)", "#ffe27a": "#fff3c0",
         "#ff3d1f": "url(#ub-fo)", "#ff8c2a": "url(#ub-fm)", "#ffe066": "url(#ub-fi)", "#ffd84a": "url(#ub-bo)", "#fff4b8": "#fffbe0",
         "#ffd34d": "url(#ub-go)", "#f1b92e": "url(#ub-go)", "#e09a14": "#c98410"}
    for a, b in m.items(): icon = icon.replace(f'fill="{a}"', f'fill="{b}"')
    return icon
def crown2():
    return crown().replace('<circle cx="22" cy="45.5" r="2.6" fill="#e8413a"></circle><circle cx="32" cy="45.5" r="2.6" fill="#3f9be6"></circle><circle cx="42" cy="45.5" r="2.6" fill="#36b25a"></circle>',
        '<path d="M32 41.5 L36 45.5 L32 49.5 L28 45.5 Z" fill="#d0303a"></path><path d="M32 41.5 L36 45.5 H28 Z" fill="#ff8a8a"></path><circle cx="21" cy="45.5" r="2" fill="#fff1b0"></circle><circle cx="43" cy="45.5" r="2" fill="#fff1b0"></circle>')
# n: (icon, ring light, ring dark, disc light, disc dark, glow, breaks out)
B = {
 1:   (star_icon(),     "#ffe27a", "#e08a10", "#e8861a", "#8e4004", "#fff0a0", False),
 2:   (rocket(),        "#8af4e6", "#0e9494", "#13808c", "#05303a", "#7ef0ff", True),
 5:   (flame(1.25),     "#f0a060", "#8a4416", "#7a3a18", "#381606", "#ff9a3c", False),
 10:  (blaze(),         "#ffb050", "#c85a10", "#e2731c", "#8e3606", "#ffb040", False),
 20:  (inferno(),       "#ff7a5a", "#b81c10", "#c82c16", "#640a04", "#ff7a30", True),
 30:  (bolt2(),         "#7cc4ff", "#1a5ad0", "#1d47a6", "#0b1a4c", "#5aa0ff", True),
 50:  (gamepad(),       "#c8d2e0", "#4a5870", "#2c3e5e", "#111a2e", "#9ab8ff", False),
 75:  (gorilla2(),      "#8ee86a", "#1e9a2a", "#22762e", "#0a3412", "#7ad86a", True),
 100: (crown2(),        "#e09cff", "#7a2ad0", "#7424c0", "#33085e", "#c878ff", False),
}
ICON_DEFS = (
 '<linearGradient id="ub-fo" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffb347"></stop><stop offset="1" stop-color="#ff4a1c"></stop></linearGradient>'
 '<linearGradient id="ub-fi" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd25a"></stop><stop offset="1" stop-color="#fff6c8"></stop></linearGradient>'
 '<linearGradient id="ub-fm" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffc04a"></stop><stop offset="1" stop-color="#ff7a22"></stop></linearGradient>'
 '<linearGradient id="ub-bo" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff6b0"></stop><stop offset=".55" stop-color="#ffd23a"></stop><stop offset="1" stop-color="#f0a010"></stop></linearGradient>'
 '<linearGradient id="ub-go" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffec8a"></stop><stop offset="1" stop-color="#f0a818"></stop></linearGradient>'
 '<linearGradient id="ub-wh" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"></stop><stop offset="1" stop-color="#d6deea"></stop></linearGradient>')
def defs():
    out = [ICON_DEFS]
    for n, (_, rl, rd, dl, dd, gl, _o) in B.items():
        out.append(f'<linearGradient id="ub-{n}-r" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{rl}"></stop><stop offset="1" stop-color="{rd}"></stop></linearGradient>'
                   f'<radialGradient id="ub-{n}-d" cx=".5" cy=".35" r=".65"><stop offset="0" stop-color="{dl}"></stop><stop offset="1" stop-color="{dd}"></stop></radialGradient>'
                   f'<radialGradient id="ub-{n}-g"><stop offset="0" stop-color="{gl}" stop-opacity=".5"></stop><stop offset="1" stop-color="{gl}" stop-opacity="0"></stop></radialGradient>')
    return "".join(out)
def svg(n, num):
    icon, rl, rd, dl, dd, gl, out_ = B[n]
    icon = recolor(icon)
    o = [f'<circle cx="32" cy="32" r="30" fill="url(#ub-{n}-r)"></circle>',
         f'<circle cx="32" cy="32" r="30" fill="none" stroke="#ffffff" stroke-opacity=".35" stroke-width="1.2"></circle>',
         f'<circle cx="32" cy="32" r="25" fill="url(#ub-{n}-d)"></circle>',
         f'<circle cx="32" cy="32" r="25" fill="none" stroke="#000000" stroke-opacity=".3" stroke-width="1.2"></circle>']
    cy = (25.5 if out_ else 27) if num else 32
    o.append(f'<circle cx="32" cy="{cy}" r="18" fill="url(#ub-{n}-g)"></circle>')
    if num:
        k = {1: .78, 2: .74, 5: .8, 50: .7}.get(n, .8 if out_ else .68)
        o.append(f'<g transform="translate(32 {cy}) scale({k}) translate(-32 -32)">{icon}</g>')
        w = 26 if n >= 100 else 21
        o.append(f'<rect x="{32 - w/2}" y="45.5" width="{w}" height="13" rx="6.5" fill="{dd}" stroke="url(#ub-{n}-r)" stroke-width="2"></rect>')
        o.append(f'<text x="32" y="55.6" fill="#ffffff" text-anchor="middle" font-size="10.5" font-weight="800" font-family="system-ui, -apple-system, sans-serif">{n}</text>')
    else:
        k = {1: 1.0, 2: .95, 5: 1.0, 20: .86, 50: .9}.get(n, 1.0)
        o.append(f'<g transform="translate(32 32) scale({k}) translate(-32 -32)">{icon}</g>')
    return "".join(o)
if __name__ == "__main__":
    import json
    art = {n: {"num": svg(n, True), "plain": svg(n, False)} for n in B}
    block = ("  // ---- BADGE ART (made by scripts/gen-badges.py: edit that, then run it) ----\n"
             f"  const BADGE_DEFS = {json.dumps(defs())};\n"
             f"  const BADGE_ART = {json.dumps({str(k): v for k, v in art.items()})};\n"
             "  // ---- END BADGE ART ----\n")
    here = os.path.dirname(os.path.abspath(__file__))
    js = os.path.join(here, "..", "public", "client", "daily-pick.js")
    s = open(js).read()
    a, b = s.find("  // ---- BADGE ART"), s.find("  // ---- END BADGE ART ----\n")
    if a < 0 or b < 0: sys.exit("BADGE ART markers not found in daily-pick.js")
    s = s[:a] + block + s[b + len("  // ---- END BADGE ART ----\n"):]
    open(js, "w").write(s)
    if "--preview" in sys.argv:
        out = sys.argv[sys.argv.index("--preview") + 1]
        row = lambda size, key, bg: f"<div style='background:{bg};padding:10px'>" + "".join(f"<svg viewBox='0 0 64 64' width='{size}' height='{size}' style='margin:8px;overflow:visible'>{art[n][key]}</svg>" for n in B) + "</div>"
        open(out, "w").write(f"<html><body style='margin:0;background:#1b1a18'><svg width='0' height='0' style='position:absolute'><defs>{defs()}</defs></svg>" + row(100, "num", "#1b1a18") + row(100, "plain", "#1b1a18") + row(56, "num", "#f6f2ea") + row(22, "plain", "#1b1a18") + "</body></html>")
