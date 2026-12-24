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
BZ = ("M12 0 C13.2 4.2 16.8 6.6 16.6 11.6 C18.2 10.3 18.9 8.4 18.8 6.4 C21.9 9.6 23.4 13.3 23.4 16.6 "
      "C23.4 21 19.3 24 12 24 C4.7 24 0.6 21 0.6 16.6 C0.6 13.4 2.1 10.4 4.5 8.3 C4.3 10.3 4.9 11.9 6.3 12.9 C6 7.7 8.4 3.7 12 0 Z")
def blaze():
    s = 1.55
    return (f'<g transform="translate({32-12*s:.2f} {32-12*s:.2f}) scale({s})">'
            f'<path d="{BZ}" fill="#a81e10" transform="translate(0 .7)"></path>'
            f'<path d="{BZ}" fill="url(#ub-bz)"></path>'
            '<path d="M12 7.5 C14.3 11 17.2 12.6 17.2 16.8 C17.2 20.3 15 22.6 12 22.6 C9 22.6 6.8 20.3 6.8 16.8 C6.8 13.8 8.8 11.4 10.3 9.8 C10.6 11.8 11.2 12.8 12.1 13.3 C11.6 11.3 11.4 9.4 12 7.5 Z" fill="#ffd23a"></path>'
            '<path d="M12 14.6 C13.6 16.6 14.6 17.7 14.6 19.5 C14.6 21.1 13.5 22.1 12 22.1 C10.5 22.1 9.4 21.1 9.4 19.5 C9.4 17.7 10.4 16.6 12 14.6 Z" fill="#fff7d6"></path></g>')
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

# ---- Days-played badges (a second set: total Dailies finished, no streak needed) ----
def sprout():
    return ('<ellipse cx="32" cy="47.5" rx="15" ry="4.8" fill="#6b4a2a"></ellipse><ellipse cx="32" cy="46.5" rx="12" ry="3" fill="#86603a"></ellipse>'
            '<path d="M32 46 C32 40 31.5 35 32 29" stroke="#4caf3c" stroke-width="3" stroke-linecap="round" fill="none"></path>'
            '<path d="M32 35 C25.5 35 19.5 31 18 23.5 C25.5 22.5 31 27 32 35 Z" fill="#6fd04a"></path>'
            '<path d="M32 30 C33.5 21.5 40 16 48 16.5 C47.5 25 40.5 30 32 30 Z" fill="#8be35e"></path>'
            '<path d="M31 33.5 C27 31 23.5 28 21 25 M33 29 C37 25.5 41 21.5 45.5 18.5" stroke="#c9f5a8" stroke-width="1.2" stroke-linecap="round" fill="none"></path>')
def mug():
    return ('<path d="M25 19 C23 16 27 14 25 10.5 M31.5 19 C29.5 16 33.5 14 31.5 10.5 M38 19 C36 16 40 14 38 10.5" stroke="#ffffff" stroke-opacity=".8" stroke-width="2" stroke-linecap="round" fill="none"></path>'
            '<path d="M43 28.5 h2.5 a6.5 6.5 0 0 1 0 13 h-2.5" stroke="#c9d3e0" stroke-width="3.6" fill="none"></path>'
            '<rect x="17" y="23" width="27" height="26" rx="5" fill="url(#ub-wh)"></rect>'
            '<ellipse cx="30.5" cy="25.2" rx="11.2" ry="2.6" fill="#6b3e1e"></ellipse>'
            '<path d="M30.5 41 C26 37.5 24.5 35.5 24.5 33.5 C24.5 31.6 26 30.4 27.6 30.4 C28.9 30.4 29.9 31.2 30.5 32.2 C31.1 31.2 32.1 30.4 33.4 30.4 C35 30.4 36.5 31.6 36.5 33.5 C36.5 35.5 35 37.5 30.5 41 Z" fill="#e8413a"></path>')
def book_open():
    return ('<path d="M9 23 V48.5 C17.5 46.5 25.5 46.5 32 49.5 C38.5 46.5 46.5 46.5 55 48.5 V23 Z" fill="#14608a"></path>'
            '<path d="M32 21.5 C26 18.5 18 18.5 11.5 20.5 V45.5 C18 43.5 26 43.5 32 46.5 Z" fill="url(#ub-wh)"></path>'
            '<path d="M32 21.5 C38 18.5 46 18.5 52.5 20.5 V45.5 C46 43.5 38 43.5 32 46.5 Z" fill="#e6ecf4"></path>'
            '<path d="M15.5 26 C20 25 25 25 28.5 26.5 M15.5 31 C20 30 25 30 28.5 31.5 M15.5 36 C20 35 25 35 28.5 36.5 M35.5 26.5 C39 25 44 25 48.5 26 M35.5 31.5 C39 30 44 30 48.5 31 M35.5 36.5 C39 35 44 35 48.5 36" stroke="#a9b8cb" stroke-width="1.3" stroke-linecap="round" fill="none"></path>'
            '<path d="M44 19.8 V30 L46.5 27.8 L49 30 V20.2" fill="#e8413a"></path>')
def quill():
    return ('<path d="M21 46 C28 32 41 16 57 4 C56 21 45 34 29 43 Z" fill="url(#ub-wh)"></path>'
            '<path d="M21 46 C32 34 44 20 57 4" stroke="#9aa6b6" stroke-width="1.6" stroke-linecap="round" fill="none"></path>'
            '<path d="M38 26 l5 1.8 M33 32 l5 1.8 M44 19 l4.5 1.6 M49 12.5 l4 1.4" stroke="#c3cddb" stroke-width="1.3" stroke-linecap="round"></path>'
            '<path d="M19.5 47 L22.5 44 L23.5 45 L20.5 48.5 Z" fill="#1b1a18"></path>'
            '<rect x="8" y="38" width="24" height="19" rx="5.5" fill="url(#ub-wh)"></rect><rect x="10.5" y="45" width="19" height="9.5" rx="3.5" fill="#2c3e8c"></rect>'
            '<rect x="13.5" y="32" width="13" height="7" rx="1.8" fill="#a8743a"></rect><rect x="13.5" y="32" width="13" height="2.4" rx="1.2" fill="#c99257"></rect>'
            '<rect x="11.5" y="40.5" width="4" height="10" rx="2" fill="#ffffff" opacity=".55"></rect>')
def glasses():
    lens = lambda x: (f'<rect x="{x}" y="22" width="22" height="18" rx="6" fill="#bfe6ff" fill-opacity=".85" stroke="#1b1a18" stroke-width="4.5"></rect>'
                      f'<path d="M{x+4} 27 L{x+9} 23.5 M{x+4} 32 L{x+13} 25" stroke="#ffffff" stroke-width="2" stroke-linecap="round" opacity=".85"></path>')
    return ('<path d="M6 27 L1 24 M58 27 L63 24" stroke="#1b1a18" stroke-width="4" stroke-linecap="round"></path>'
            + lens(6) + lens(36) +
            '<path d="M28 29 C30 26.5 34 26.5 36 29" stroke="#1b1a18" stroke-width="4.5" fill="none"></path>'
            '<rect x="28.5" y="25" width="7" height="6" rx="1" fill="#f4efe6" transform="rotate(-12 32 28)"></rect>'
            '<path d="M29 26.5 L35 29.5 M29.5 29.5 L34.5 26.5" stroke="#c9bfae" stroke-width=".9"></path>')
def book_stack():
    return ('<rect x="13" y="42" width="38" height="9" rx="2" fill="#d8323a"></rect><rect x="45" y="43.5" width="4.5" height="6" rx="1" fill="#f4efe6"></rect>'
            '<rect x="17" y="33" width="33" height="9" rx="2" fill="#3f9be6"></rect><rect x="18.5" y="34.5" width="4.5" height="6" rx="1" fill="#f4efe6"></rect>'
            '<g transform="rotate(-7 32 28)"><rect x="14.5" y="23.5" width="34" height="9" rx="2" fill="#36b25a"></rect><rect x="42.5" y="25" width="4.5" height="6" rx="1" fill="#f4efe6"></rect>'
            '<path d="M24 23.5 V16.5 L26.5 18.5 L29 16.5 V23.5" fill="#ffd34d"></path></g>'
            '<path d="M13 46.5 H45 M17 37.5 H50" stroke="#000000" stroke-opacity=".15" stroke-width="1.2"></path>')
def bulb():
    rays = "".join(f'<path d="M{32+15*math.sin(a):.1f} {27-15*math.cos(a):.1f} L{32+19.5*math.sin(a):.1f} {27-19.5*math.cos(a):.1f}" stroke="#fff3b0" stroke-width="2" stroke-linecap="round"></path>'
                   for a in [math.radians(d) for d in (-80, -45, 0, 45, 80)])
    return (rays + '<circle cx="32" cy="27" r="12" fill="#ffd84a"></circle>'
            '<path d="M25.5 34.5 C27 37.5 27 40 27 42 H37 C37 40 37 37.5 38.5 34.5 Z" fill="#ffd84a"></path>'
            '<path d="M28 31 L30 25.5 L32 31 L34 25.5 L36 31" stroke="#c98410" stroke-width="1.5" stroke-linejoin="round" fill="none"></path>'
            '<circle cx="27.5" cy="22.5" r="3" fill="#ffffff" opacity=".55"></circle>'
            '<rect x="26.5" y="42" width="11" height="3.4" rx="1.2" fill="#b4bfcd"></rect><rect x="27.5" y="45.8" width="9" height="3.4" rx="1.2" fill="#8e9aae"></rect><rect x="29.5" y="49.5" width="5" height="2.4" rx="1.2" fill="#6f7a8c"></rect>')
def grad_cap():
    return ('<path d="M20 31 V39.5 C20 44 44 44 44 39.5 V31 L32 36 Z" fill="#1d2433"></path>'
            '<path d="M32 17.5 L57 27 L32 36.5 L7 27 Z" fill="#2f3a52"></path><path d="M32 17.5 L57 27 L32 22.5 L7 27 Z" fill="#46557a"></path>'
            '<path d="M32 27 L49.5 30.5 V41" stroke="#ffd34d" stroke-width="2" stroke-linecap="round" fill="none"></path>'
            '<path d="M47.5 40 h4 l1 7 h-6 Z" fill="#f1b92e"></path><circle cx="32" cy="27" r="2" fill="#ffd34d"></circle>')
def owl():
    return ('<path d="M20 20 L23.5 13 L27 19 Z M44 20 L40.5 13 L37 19 Z" fill="#6e5230"></path>'
            '<ellipse cx="32" cy="34" rx="14.5" ry="16.5" fill="#8a6a44"></ellipse>'
            '<path d="M18 33 C14 40 16 47 22 49 C20 44 20 39 21 34 Z M46 33 C50 40 48 47 42 49 C44 44 44 39 43 34 Z" fill="#6e5230"></path>'
            '<ellipse cx="32" cy="40" rx="9" ry="9.5" fill="#d9c29a"></ellipse>'
            '<path d="M28 37 l1.5 1.5 l1.5 -1.5 M33 37 l1.5 1.5 l1.5 -1.5 M30.5 42 l1.5 1.5 l1.5 -1.5" stroke="#b39a6c" stroke-width="1.1" fill="none" stroke-linecap="round"></path>'
            '<circle cx="26" cy="28" r="6.2" fill="#fff6e0"></circle><circle cx="38" cy="28" r="6.2" fill="#fff6e0"></circle>'
            '<circle cx="26" cy="28" r="3.2" fill="#1b1a18"></circle><circle cx="38" cy="28" r="3.2" fill="#1b1a18"></circle>'
            '<circle cx="27.1" cy="26.9" r="1.1" fill="#ffffff"></circle><circle cx="39.1" cy="26.9" r="1.1" fill="#ffffff"></circle>'
            '<path d="M32 31 L29.6 34.2 L32 36.6 L34.4 34.2 Z" fill="#f0a818"></path>'
            '<path d="M27 50 v2.5 M29.5 50 v2.5 M34.5 50 v2.5 M37 50 v2.5" stroke="#f0a818" stroke-width="1.8" stroke-linecap="round"></path>')
def laurel():
    leaves = []
    for side in (-1, 1):
        for i in range(6):
            deg = (245 - i * 21) if side < 0 else (-65 + i * 21)
            a = math.radians(deg)
            x, y = 32 + 18 * math.cos(a), 33 - 18 * math.sin(a)
            fill = "#7ccf52" if i % 2 == 0 else "#5aa83a"
            leaves.append(f'<ellipse cx="{x:.1f}" cy="{y:.1f}" rx="3" ry="6" fill="{fill}" transform="rotate({-deg + (8 if side < 0 else -8):.0f} {x:.1f} {y:.1f})"></ellipse>')
    star_pts = star(32, 32, 11, 4.8, 5)
    return ('<path d="M24.5 50 C28 47.5 36 47.5 39.5 50 L37 53.5 C34 52 30 52 27 53.5 Z" fill="#e8413a"></path>' + "".join(leaves)
            + f'<polygon points="{star_pts}" fill="#b86a00" transform="translate(0 1.4)"></polygon><polygon points="{star_pts}" fill="#ffd34d" stroke="#fff3b0" stroke-width="1" stroke-linejoin="round"></polygon>')
def clover():
    # Plump, glossy heart leaves: deep shadow layer, juicy gradient body,
    # pale vein, a big wet highlight and a dew drop.
    body = 'M32 31 C24 26 17 17 21.5 10.5 C25 6 30.5 7.5 32 12.5 C33.5 7.5 39 6 42.5 10.5 C47 17 40 26 32 31 Z'
    def leaf(a):
        return (f'<g transform="rotate({a} 32 31)">'
                f'<path d="{body}" fill="#0d4a1c" transform="translate(0 1.6)"></path>'
                f'<path d="{body}" fill="url(#ub-cl)" stroke="#c8ffb8" stroke-opacity=".55" stroke-width=".7"></path>'
                '<path d="M32 30 C31.6 24 31.8 18 32 13.5" stroke="#d6ffc4" stroke-opacity=".55" stroke-width="1.1" fill="none" stroke-linecap="round"></path>'
                '<path d="M24.5 12.5 C26.5 10.5 29 11 29.8 13.4 C27.6 13 25.8 14 24.8 16 Z" fill="#ffffff" opacity=".55"></path>'
                '<path d="M35 12 C37.5 10.6 40.6 11.2 41.4 14 C39.6 13.2 37.2 13.2 35 12 Z" fill="#ffffff" opacity=".3"></path>'
                '</g>')
    stem = ('<path d="M32.5 32 C34 40 37.5 46 43.5 51" stroke="#0d4a1c" stroke-width="4.4" fill="none" stroke-linecap="round"></path>'
            '<path d="M32.5 32 C34 40 37.5 46 43.5 51" stroke="url(#ub-cs)" stroke-width="3" fill="none" stroke-linecap="round"></path>')
    dew = ('<circle cx="44" cy="23" r="2.4" fill="#e8fff4" opacity=".75"></circle>'
           '<circle cx="43.3" cy="22.2" r=".9" fill="#ffffff"></circle>')
    sparks = ('<path d="M13 15 l.9 2 2 .9 -2 .9 -.9 2 -.9 -2 -2 -.9 2 -.9 Z" fill="#fff6c8"></path>'
              '<path d="M51 44 l.7 1.6 1.6 .7 -1.6 .7 -.7 1.6 -.7 -1.6 -1.6 -.7 1.6 -.7 Z" fill="#fff6c8"></path>')
    return (stem + "".join(leaf(a) for a in (45, 135, 225, 315))
            + '<circle cx="32" cy="31" r="3" fill="#2a9a3c"></circle><circle cx="31.3" cy="30.2" r="1.1" fill="#b8ffb0" opacity=".8"></circle>'
            + dew + sparks)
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
def flame20():
    # One big flame whose tip curls up out of the ring (like the reference art).
    return ('<path d="M32 58 C18.5 58 10 49.5 10 38.5 C10 30 14 24.5 18.5 19.5 C18.5 24.5 20.5 28 23.5 29.5 C22 19 28 8 41 -5 C38 4 40 10 45 15 C47 12 47.5 9 47 6 C53 13 55.5 23 54.5 36 C53.5 49 45.5 58 32 58 Z" fill="url(#ub-fr)"></path>'
            '<path d="M32 56 C22 56 16 49 16 40 C16 33 19.5 28.5 23 25 C23.5 29 25 31.5 27.5 33 C26.5 24 30 15 38 7 C37.5 14 40 19 44 23 C47 27 49 32 48.5 40 C48 49 41.5 56 32 56 Z" fill="url(#ub-fm)"></path>'
            '<path d="M32 55 C26 55 22 50.5 22 44.5 C22 39 25 35.5 28 32.5 C28.5 35 29.5 36.5 31 37.5 C30.5 32 32.5 27 36.5 22.5 C37 27 39 30 41 33 C42.5 35.5 43 39 42.5 44 C42 50.5 37.5 55 32 55 Z" fill="url(#ub-fi)"></path>'
            '<path d="M32 54 C29 54 27 51.5 27 48.5 C27 45 29.5 42.5 32 39.5 C34.5 42.5 37 45 37 48.5 C37 51.5 35 54 32 54 Z" fill="#fffbe6"></path>')
def gorilla3():
    # A gorilla's head and shoulders, angry, close to the reference art.
    return ('<path d="M12 47 C14 40.5 22 38.5 32 38.5 C42 38.5 50 40.5 52 47 A25 25 0 0 1 12 47 Z" fill="url(#ub-gf)"></path>'
            '<circle cx="12.8" cy="30" r="5.2" fill="#2a2a2f"></circle><circle cx="51.2" cy="30" r="5.2" fill="#2a2a2f"></circle>'
            '<circle cx="13.3" cy="30" r="2.6" fill="#55493f"></circle><circle cx="50.7" cy="30" r="2.6" fill="#55493f"></circle>'
            '<path d="M32 3 C44 3 51 11 51.5 22 C52 30 51 36 50 40 C48 50 41 55 32 55 C23 55 16 50 14 40 C13 36 12 30 12.5 22 C13 11 20 3 32 3 Z" fill="url(#ub-gh)"></path>'
            '<path d="M24 8.5 l1.6 3 M32 6.5 v3.2 M40 8.5 l-1.6 3 M19 14 l2.2 2.2 M45 14 l-2.2 2.2" stroke="#4b4b54" stroke-width="1.3" stroke-linecap="round" fill="none"></path>'
            '<path d="M17 24 C17 19 22 17 26 18.5 C28.5 19.5 30.5 20 32 20 C33.5 20 35.5 19.5 38 18.5 C42 17 47 19 47 24 C47 28 45.5 30.5 46 34 C47.5 44 42 53 32 53 C22 53 16.5 44 18 34 C18.5 30.5 17 28 17 24 Z" fill="url(#ub-sk)"></path>'
            '<ellipse cx="32" cy="45" rx="9.5" ry="6.5" fill="#857a70" opacity=".55"></ellipse>'
            '<path d="M16 24.5 C19 20 25 20 31 25.5 L32 26.5 L33 25.5 C39 20 45 20 48 24.5 C46 24 41 24 37 27.5 C35 29 33.5 29.5 32 29.5 C30.5 29.5 29 29 27 27.5 C23 24 18 24 16 24.5 Z" fill="#232327"></path>'
            '<path d="M21.6 28.4 Q25.6 27.2 29.2 30.4 Q25 32 21.6 28.4 Z M42.4 28.4 Q38.4 27.2 34.8 30.4 Q39 32 42.4 28.4 Z" fill="url(#ub-ey)"></path>'
            '<circle cx="26.3" cy="29.9" r="1.1" fill="#1d1008"></circle><circle cx="37.7" cy="29.9" r="1.1" fill="#1d1008"></circle>'
            '<path d="M29.5 30.5 C30 33 29 35 27.3 37 C29 38.6 30.5 39.2 32 39.2 C33.5 39.2 35 38.6 36.7 37 C35 35 34 33 34.5 30.5 C33.5 31.3 30.5 31.3 29.5 30.5 Z" fill="#4a433d"></path>'
            '<ellipse cx="29.7" cy="37.5" rx="1.9" ry="1.25" fill="#17171a"></ellipse><ellipse cx="34.3" cy="37.5" rx="1.9" ry="1.25" fill="#17171a"></ellipse>'
            '<path d="M25.5 47 C28.5 44 35.5 44 38.5 47" stroke="#17171a" stroke-width="1.9" stroke-linecap="round" fill="none"></path>'
            '<path d="M29 50.3 C31 51 33 51 35 50.3" stroke="#3e3833" stroke-width="1" stroke-linecap="round" fill="none"></path>')
# The 50 and 75 icons as the owner drew them (on a 128 grid, centered near 64,59).
def from128(inner, cy=59):
    return f'<g transform="translate(32 32) scale(.5) translate(-64 -{cy})">{inner}</g>'
def controller50():
    return from128('<path d="M39 34 Q28 34 24 51 L20 66 Q17 79 28 80 Q35 81 46 68 H82 Q93 81 100 80 Q111 79 108 66 L104 51 Q100 34 89 34 H76 L71 39 H57 L52 34 Z" fill="url(#ub-ctl)" stroke="#EAF5FF" stroke-width="1.5"></path>'
        '<path d="M37 43 H45 V51 H53 V59 H45 V67 H37 V59 H29 V51 H37 Z" fill="#17364D" stroke-linejoin="round"></path>'
        '<g stroke="#183347" stroke-width="1.2"><circle cx="86" cy="43" r="4" fill="#65C84C"></circle><circle cx="77" cy="52" r="4" fill="#38A7E6"></circle>'
        '<circle cx="95" cy="52" r="4" fill="#F45B39"></circle><circle cx="86" cy="61" r="4" fill="#E5C63C"></circle></g>', 57)
def gorilla75():
    return from128('<ellipse cx="35" cy="54" rx="10" ry="12" fill="#A4876D"></ellipse><ellipse cx="93" cy="54" rx="10" ry="12" fill="#A4876D"></ellipse>'
        '<path d="M64 22 C45 22 35 39 35 54 L28 72 Q29 88 47 90 H81 Q99 88 100 72 L93 54 C93 39 83 22 64 22 Z" fill="url(#ub-fur)" stroke="#13232D" stroke-width="2"></path>'
        '<path d="M39 48 Q43 38 54 45 L64 50 L74 45 Q85 38 89 48 Q93 58 80 64 H48 Q35 58 39 48 Z" fill="url(#ub-skin)"></path>'
        '<path d="M43 48 Q49 45 60 54 L57 59 Q46 59 43 48 Z M85 48 Q79 45 68 54 L71 59 Q82 59 85 48 Z" fill="#15212B"></path>'
        '<path d="M47 53 L56 55 M72 55 L81 53" fill="none" stroke="#E5BD7E" stroke-width="2.5" stroke-linecap="round"></path>'
        '<path d="M64 57 Q50 57 46 68 Q39 80 48 85 Q64 92 80 85 Q89 80 82 68 Q78 57 64 57 Z" fill="url(#ub-skin)" stroke="#80654F" stroke-width="1.3"></path>'
        '<path d="M54 64 Q58 60 62 66 Q59 71 54 67 Z M74 64 Q70 60 66 66 Q69 71 74 67 Z" fill="#292625"></path>'
        '<path d="M51 80 Q64 73 77 80" fill="none" stroke="#332A26" stroke-width="3" stroke-linecap="round"></path>', 56)
def recolor(icon):
    m = {"#ff7a2f": "url(#ub-fo)", "#ffd24d": "url(#ub-fi)", "#ff4a2a": "url(#ub-fo)", "#ff9a35": "url(#ub-fm)", "#ffe27a": "#fff3c0",
         "#ff3d1f": "url(#ub-fo)", "#ff8c2a": "url(#ub-fm)", "#ffe066": "url(#ub-fi)", "#ffd84a": "url(#ub-bo)", "#fff4b8": "#fffbe0",
         "#ffd34d": "url(#ub-go)", "#f1b92e": "url(#ub-go)", "#e09a14": "#c98410"}
    for a, b in m.items(): icon = icon.replace(f'fill="{a}"', f'fill="{b}"')
    return icon
def struck4(mark="check"):
    # The Unstruck logo: three tiles struck out by red lines, one left standing
    # (gold here, for the week's winner). 2 x 2 tiles of 15, 4 apart, centered.
    t, g, o = 15, 4, 15.0
    pos = [(o, o), (o + t + g, o), (o, o + t + g), (o + t + g, o + t + g)]
    out = ""
    for i, (x, y) in enumerate(pos):
        if i < 3:
            out += f'<rect x="{x}" y="{y}" width="{t}" height="{t}" rx="4" fill="#5f5a52"></rect>'
            out += f'<path d="M{x + 3} {y + t / 2} H{x + t - 3}" stroke="#ff5a5f" stroke-width="2.6" stroke-linecap="round" fill="none"></path>'
        else:
            out += f'<rect x="{x}" y="{y}" width="{t}" height="{t}" rx="4" fill="#ffd34d"></rect>'
            out += f'<rect x="{x}" y="{y}" width="{t}" height="{t}" rx="4" fill="url(#ub-go)"></rect>'
            cx, cy = x + t / 2, y + t / 2
            if mark == "check":
                out += f'<path d="M{cx - 4} {cy + .2} L{cx - 1} {cy + 3.2} L{cx + 4.4} {cy - 3}" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" fill="none"></path>'
            else:
                out += f'<polygon points="{star(cx, cy, 5.2, 2.2, 5)}" fill="#ffffff"></polygon>'
    return out
def crown2():
    return crown().replace('<circle cx="22" cy="45.5" r="2.6" fill="#e8413a"></circle><circle cx="32" cy="45.5" r="2.6" fill="#3f9be6"></circle><circle cx="42" cy="45.5" r="2.6" fill="#36b25a"></circle>',
        '<path d="M32 41.5 L36 45.5 L32 49.5 L28 45.5 Z" fill="#d0303a"></path><path d="M32 41.5 L36 45.5 H28 Z" fill="#ff8a8a"></path><circle cx="21" cy="45.5" r="2" fill="#fff1b0"></circle><circle cx="43" cy="45.5" r="2" fill="#fff1b0"></circle>')
# Skill badges (id 2101 on): no number.
def tile(x, y, t, fill, extra=""):
    return f'<rect x="{x}" y="{y}" width="{t}" height="{t}" rx="3.2" fill="{fill}"></rect>' + extra
def line(d, color="#ffffff", w=3.4):
    return f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round"></path>'
def flagpole():
    return ('<ellipse cx="32" cy="48" rx="15" ry="4.2" fill="#2f7a3c"></ellipse><ellipse cx="29" cy="47.6" rx="4.6" ry="1.7" fill="#06260f"></ellipse>'
            + line("M29 47 V17", "#f4efe4", 2.6) + '<path d="M30 17 L46 23 L30 29 Z" fill="#ff5a5f"></path>')
def ace():
    return ('<rect x="20" y="14" width="24" height="35" rx="4.5" fill="#fffdf6" transform="rotate(-6 32 32)"></rect>'
            '<g transform="rotate(-6 32 32)"><path d="M27.4 26 L33 21.5 V41 M27.4 41 H38.4" fill="none" stroke="#2b62c4" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"></path></g>')
def mind():
    return ('<path d="M14 32 Q32 13 50 32 Q32 51 14 32 Z" fill="#fffdf6"></path><circle cx="32" cy="32" r="8.6" fill="#7a4fd0"></circle><circle cx="32" cy="32" r="4.2" fill="#1b0f38"></circle><circle cx="35" cy="28.8" r="2" fill="#ffffff"></circle>')
def wings():
    return ('<path d="M32 27 Q24 15 9 17 Q12 22 17 23.6 Q14 24.6 13 27.4 Q18 31 24 30.6 Q22 32.6 22.6 35 Q28 36.6 32 45 Q36 36.6 41.4 35 Q42 32.6 40 30.6 Q46 31 51 27.4 Q50 24.6 47 23.6 Q52 22 55 17 Q40 15 32 27 Z" fill="#ffd84a"></path><path d="M32 45 L28.6 51 H35.4 Z" fill="#ffd84a"></path><circle cx="32" cy="27.5" r="4.4" fill="#fffdf6"></circle><path d="M32 28.4 L34.6 29.4 L32 32.4 L29.4 29.4 Z" fill="#ff9a35"></path>')
def steady():
    return "".join(tile(12.5 + i * 13.5, 25.5, 12, "#4f9b5c", line(f"M{15.7 + i * 13.5} {31.8} l2 2.1 l3.7 -4.3", w=2.3)) for i in range(3))
def threes():
    return "".join(tile(16 + c * 11.2, 16 + r * 11.2, 9.6, "#4f9b5c" if c == [1, 0, 2][r] else "#5f5a52") for r in range(3) for c in range(3))
def breaker():
    return (line("M13 32 H26 M38 32 H51", "#d9d2c4", 4.2) + '<path d="M36 11 L24 33 H31.5 L27.5 53 L41 28.5 H33.4 Z" fill="#ffd84a"></path>')
def shield():
    return ('<path d="M32 12 L49 18 V31 Q49 45 32 53 Q15 45 15 31 V18 Z" fill="#e8eef6"></path><path d="M32 12 L49 18 V31 Q49 45 32 53 Z" fill="#b4c4d8"></path>' + line("M24.5 32 L30 37.6 L40 26.6", "#2b62c4", 4.4))
def gem():
    return ('<path d="M20 18 H44 L53 29 L32 51 L11 29 Z" fill="#7fe8f0"></path><path d="M20 18 L24 29 H11 Z M44 18 L40 29 H53 Z" fill="#4cc4d8"></path><path d="M24 29 H40 L32 51 Z" fill="#b8f6fa"></path><path d="M20 18 H44 L40 29 H24 Z" fill="#dffcff"></path>')
# n: (icon, ring light, ring dark, disc light, disc dark, glow, breaks out)
B = {
 1:   (star_icon(),     "#ffe27a", "#e08a10", "#2c3a8c", "#0c1238", "#fff0a0", False),
 2:   (rocket(),        "#8af4e6", "#0e9494", "#13808c", "#05303a", "#7ef0ff", True),
 5:   (flame(1.25),     "#f0a060", "#8a4416", "#7a3a18", "#381606", "#ff9a3c", False),
 10:  (blaze(),         "#ffb050", "#c85a10", "#3a1a46", "#10061a", "#ff8a3c", False),
 20:  (flame20(),       "#ff7a5a", "#b81c10", "#8a1e0c", "#2e0603", "#ff7a30", True),
 30:  (bolt2(),         "#7cc4ff", "#1a5ad0", "#1d47a6", "#0b1a4c", "#5aa0ff", True),
 50:  (controller50(),  "#D9E8F5", "#45627C", "#254B69", "#081A2B", "#9ab8ff", True),
 75:  (gorilla75(),    "#8BF67A", "#087B32", "#145B39", "#05291C", "#7ad86a", True),
 100: (crown2(),        "#e09cff", "#7a2ad0", "#7424c0", "#33085e", "#c878ff", True),
 # Days played (id 1000 + days; the pill shows the days).
 1005: (sprout(),       "#b6f29a", "#3a8a2a", "#4a8c34", "#173a12", "#a8f080", False),
 1010: (mug(),          "#f0c79a", "#8a5a2e", "#7a4e2a", "#2e1a0c", "#ffcf90", False),
 1020: (book_open(),    "#8fe6d8", "#1b7f74", "#1d6f6a", "#08302e", "#7fe8de", False),
 1030: (quill(),        "#b0b8ff", "#3a44b0", "#3a3f9c", "#12143e", "#9aa4ff", False),
 1050: (glasses(),      "#ff9a9a", "#a8242a", "#8c2228", "#350a0d", "#ff8a8a", False),
 1075: (bulb(),         "#ffe08a", "#c98a10", "#b0700c", "#3e2604", "#ffe070", True),
 1100: (grad_cap(),     "#9ec4ff", "#1f4f9c", "#1d3f7c", "#08142e", "#8ab8ff", True),
 1200: (owl(),          "#d6c29a", "#6e5630", "#5e4a2a", "#221a0c", "#e8d29a", True),
 2001: (clover(),       "#fff1b0", "#c9900f", "#2f7a3c", "#06260f", "#9dff8a", False),
 2101: (flagpole(),     "#a6f0b4", "#2f7a3c", "#2f6a46", "#0c2216", "#9dff8a", False),
 2102: (ace(),          "#9ec4ff", "#1f4f9c", "#1d3f7c", "#08142e", "#8ab8ff", False),
 2103: (mind(),         "#d2b8ff", "#6a3ac0", "#5630a4", "#1b0c3c", "#c8a4ff", False),
 2104: (wings(),        "#ffc98a", "#b8601a", "#8a3a1a", "#320f06", "#ffb060", False),
 2105: (steady(),       "#c8d6e4", "#5a7088", "#34485c", "#101a24", "#a8c8e8", False),
 2106: (threes(),       "#ffe9a8", "#b98a1a", "#34312d", "#0e0d0c", "#ffd870", False),
 2107: (breaker(),      "#ff9a9a", "#a8242a", "#8c2228", "#350a0d", "#ff8a8a", False),
 2108: (shield(),       "#7cc4ff", "#1a5ad0", "#1d47a6", "#0b1a4c", "#5aa0ff", False),
 2109: (gem(),          "#8af4e6", "#0e9494", "#0f5a72", "#05202e", "#7ef0ff", False),
 1365: (laurel(),       "#ffe9a8", "#b98a1a", "#6a2a9c", "#26083e", "#ffd870", True),
 # Tournament winners (id 3000 + the tournament's number; the pill shows #n).
 3001: (struck4(),       "#ffe9a8", "#b98a1a", "#34312d", "#0e0d0c", "#ffd870", False),
}
ICON_DEFS = (
 '<linearGradient id="ub-bz" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff7a2a"></stop><stop offset="1" stop-color="#ff3d1f"></stop></linearGradient>'

 '<linearGradient id="ub-fo" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffb347"></stop><stop offset="1" stop-color="#ff4a1c"></stop></linearGradient>'
 '<linearGradient id="ub-fi" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd25a"></stop><stop offset="1" stop-color="#fff6c8"></stop></linearGradient>'
 '<linearGradient id="ub-fm" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffc04a"></stop><stop offset="1" stop-color="#ff7a22"></stop></linearGradient>'
 '<linearGradient id="ub-bo" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff6b0"></stop><stop offset=".55" stop-color="#ffd23a"></stop><stop offset="1" stop-color="#f0a010"></stop></linearGradient>'
 '<linearGradient id="ub-go" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffec8a"></stop><stop offset="1" stop-color="#f0a818"></stop></linearGradient>'
 '<linearGradient id="ub-wh" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"></stop><stop offset="1" stop-color="#d6deea"></stop></linearGradient>'
 '<linearGradient id="ub-ctl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"></stop><stop offset="1" stop-color="#A6BED1"></stop></linearGradient>'
 '<linearGradient id="ub-fur" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#506C82"></stop><stop offset="1" stop-color="#111F2D"></stop></linearGradient>'
 '<linearGradient id="ub-skin" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#E0C6A3"></stop><stop offset="1" stop-color="#9B785B"></stop></linearGradient>'
 '<linearGradient id="ub-fr" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff9a30"></stop><stop offset="1" stop-color="#e0280e"></stop></linearGradient>'
 '<radialGradient id="ub-gh" cx=".5" cy=".2" r=".8"><stop offset="0" stop-color="#55555e"></stop><stop offset="1" stop-color="#1e1e22"></stop></radialGradient>'
 '<radialGradient id="ub-sk" cx=".5" cy=".45" r=".6"><stop offset="0" stop-color="#8a7e74"></stop><stop offset="1" stop-color="#4c4540"></stop></radialGradient>'
 '<radialGradient id="ub-ey" cx=".55" cy=".5" r=".6"><stop offset="0" stop-color="#ffd24a"></stop><stop offset="1" stop-color="#e8561a"></stop></radialGradient>'
 '<radialGradient id="ub-cl" cx=".42" cy=".3" r=".85"><stop offset="0" stop-color="#b6ff8a"></stop><stop offset=".45" stop-color="#4fd65c"></stop><stop offset="1" stop-color="#17883a"></stop></radialGradient>'
 '<linearGradient id="ub-cs" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6fe07a"></stop><stop offset="1" stop-color="#238a3a"></stop></linearGradient>'
 '<linearGradient id="ub-gf" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b3a2e"></stop><stop offset="1" stop-color="#0b150c"></stop></linearGradient>')
def defs():
    out = [ICON_DEFS]
    for n, (_, rl, rd, dl, dd, gl, _o) in B.items():
        out.append(f'<linearGradient id="ub-{n}-r" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{rl}"></stop><stop offset="1" stop-color="{rd}"></stop></linearGradient>'
                   f'<radialGradient id="ub-{n}-d" cx=".5" cy=".35" r=".65"><stop offset="0" stop-color="{dl}"></stop><stop offset="1" stop-color="{dd}"></stop></radialGradient>'
                   f'<radialGradient id="ub-{n}-g"><stop offset="0" stop-color="{gl}" stop-opacity="{.14 if n >= 3000 else .3 if n > 2100 else .5}"></stop><stop offset="1" stop-color="{gl}" stop-opacity="0"></stop></radialGradient>')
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
        k = {1: .78, 2: .74, 5: .8, 10: .86, 50: 1.16, 75: 1.26, 100: 1.5}.get(n, .8 if out_ else .68)
        if n >= 1000: k = 1.12 if out_ else .84
        if n >= 3000:  # a tournament's winner: the cup, and "#n" in the pill
            o.append(f'<g transform="translate(32 {cy}) scale(.84) translate(-32 -32)">{icon}</g>')
            o.append(f'<rect x="21" y="45.5" width="22" height="13" rx="6.5" fill="{dd}" stroke="url(#ub-{n}-r)" stroke-width="2"></rect>')
            o.append(f'<text x="32" y="55.6" fill="#ffffff" text-anchor="middle" font-size="10.5" font-weight="800" font-family="system-ui, -apple-system, sans-serif">#{n % 1000}</text>')
            return "".join(o)
        if n >= 2000:  # special badges: no number, the icon centered and big
            o[-1] = f'<circle cx="32" cy="32" r="18" fill="url(#ub-{n}-g)"></circle>'
            o.append(f'<g transform="translate(32 32) scale(1.05) translate(-32 -32)">{icon}</g>')
            return "".join(o)
        o.append(f'<g transform="translate(32 {cy}) scale({k}) translate(-32 -32)">{icon}</g>')
        label = n % 1000 if n >= 1000 else n
        w = 26 if label >= 100 else 21
        o.append(f'<rect x="{32 - w/2}" y="45.5" width="{w}" height="13" rx="6.5" fill="{dd}" stroke="url(#ub-{n}-r)" stroke-width="2"></rect>')
        o.append(f'<text x="32" y="55.6" fill="#ffffff" text-anchor="middle" font-size="10.5" font-weight="800" font-family="system-ui, -apple-system, sans-serif">{label}</text>')
    else:
        k = {1: 1.0, 2: .95, 5: 1.0, 20: .86, 50: 1.45, 75: 1.55, 100: 1.85}.get(n, 1.0)
        if n >= 1000: k = 1.45 if out_ else 1.14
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
