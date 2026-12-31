// scripts/build-unstruck.js — assembles Unstruck as a self-contained static
// site in dist/unstruck/, for Cloudflare Pages (or any static host).
//
//   node scripts/build-unstruck.js
//
// The game itself lives in public/ (client/daily-pick.js, css/daily-pick.css,
// unstruck/) and is shared with the main site; this only copies it into one
// folder with local paths, and points the link-preview tags at the site's
// address because most apps only show a preview image from a full https://
// address. The address is SITE_URL below (or the SITE_URL build variable).

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const root = path.join(__dirname, "..");
const pub = path.join(root, "public");
const out = path.join(root, "dist", "unstruck");
const SITE_URL = "https://playunstruck.com"; // the live address (the old one, play.unstruck.workers.dev, forwards here)
const site = (process.env.SITE_URL || SITE_URL).replace(/\/+$/, "");

// Files copied as they are: [from (in public/), to (in the site)].
const files = [
  ["client/daily-pick.js", "game.js"],
  ["client/supabase-2.45.4.js", "supabase-2.45.4.js"], // accounts (test site), loaded only when used
  ["unstruck/sw.js", "sw.js"], // shows the daily reminder notification (only once a player turns it on)
  ["css/daily-pick.css", "game.css"],
  ["unstruck/unstruck.css", "unstruck.css"],
  ["wordlists/daily-pick-words.txt", "words.txt"],
  ["wordlists/guesses.txt", "guesses.txt"], // typed guesses (a Sunday special's "Type a word")
  ["assets/unstruck/unstruck-logo.svg", "logo.svg"],
  ["unstruck/og-image.png", "og-image.png"],
  ["unstruck/apple-touch-icon.png", "apple-touch-icon.png"],
  ["unstruck/icon-192.png", "icon-192.png"],
  ["unstruck/badge-96.png", "badge-96.png"], // the notification's status-bar icon (one color)
  ["unstruck/icon-512.png", "icon-512.png"],
  ["unstruck/manifest.json", "manifest.json"]
];

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const version = {};
for (const [from, to] of files) {
  const data = fs.readFileSync(path.join(pub, from));
  fs.writeFileSync(path.join(out, to), data);
  // A short content hash, so browsers fetch a file again only when it changed.
  version[to] = crypto.createHash("sha1").update(data).digest("hex").slice(0, 8);
}

// The game's own files also carry their version in the name, so a browser can't
// keep an old file for a new version. (The plain names stay as well: the Worker
// hands them out when a version isn't there, see currentFile in archive-gate.js.)
const named = file => {
  const [base, ext] = file.split(".");
  const name = `${base}.${version[file]}.${ext}`;
  fs.copyFileSync(path.join(out, file), path.join(out, name));
  return name;
};
const GAME_JS = named("game.js"), GAME_CSS = named("game.css"), PAGE_CSS = named("unstruck.css");

// The Weekly's pictures (only the flags are played) and their color data.
// (Only while the Weekly is switched on in client/daily-pick.js.)
const WEEKLY = true;
if (WEEKLY) {
  fs.mkdirSync(path.join(out, "media"), { recursive: true });
  fs.copyFileSync(path.join(pub, "unstruck-media/weekly.json"), path.join(out, "media/weekly.json"));
  fs.copyFileSync(path.join(pub, "unstruck-media/word-themes.json"), path.join(out, "media/word-themes.json")); // the test lab's Themes grid
  fs.cpSync(path.join(pub, "unstruck-media/flags"), path.join(out, "media/flags"), { recursive: true });
}

// The page: same as public/unstruck/index.html, with every path local.
let html = fs.readFileSync(path.join(pub, "unstruck/index.html"), "utf8");
const swaps = [
  [/href="\.\.\/assets\/unstruck\/unstruck-logo\.svg"/, `href="logo.svg?v=${version["logo.svg"]}"`],
  [/href="unstruck\.css\?v=[^"]*"/, `href="${PAGE_CSS}"`],
  [/href="\.\.\/css\/daily-pick\.css\?v=[^"]*"/, `href="${GAME_CSS}"`],
  [/src="\.\.\/client\/daily-pick\.js\?v=[^"]*" data-words="[^"]*" data-media="[^"]*"/, `src="${GAME_JS}" data-words="words.txt?v=${version["words.txt"]}" data-media="media/"`],
  // The preview image is versioned too, so apps that cache it pick up a new one.
  [/<meta property="og:image" content="[^"]*">/, `<meta property="og:image" content="${site}/og-image.png?v=${version["og-image.png"]}">\n  <meta property="og:url" content="${site}/">`],
  [/<meta name="twitter:image" content="[^"]*">/, `<meta name="twitter:image" content="${site}/og-image.png?v=${version["og-image.png"]}">`]
];
for (const [pattern, replacement] of swaps) {
  if (!pattern.test(html)) throw new Error(`build-unstruck: couldn't find ${pattern} in public/unstruck/index.html`);
  html = html.replace(pattern, replacement);
}

// The test lab (does something on the test site only): the same page, opening
// straight into the lab, at /lab.
const lab = html.replace(/<script src="(game\.[^"]*)"/, '<script src="$1" data-lab')
  .replace(/<title>[^<]*<\/title>/, "<title>Unstruck – test lab</title>")
  .replace("<head>", '<head>\n  <meta name="robots" content="noindex">');
if (!lab.includes("data-lab")) throw new Error("build-unstruck: couldn't make the lab page");
// (both with the test site's feedback chat, client/lab-chat.js)
const labChat = fs.readFileSync(path.join(pub, "client/lab-chat.js"));
fs.writeFileSync(path.join(out, "lab-chat.js"), labChat);
const withChat = page => page.replace("</body>", `  <script src="/lab-chat.js?v=${crypto.createHash("sha1").update(labChat).digest("hex").slice(0, 8)}"></script>\n</body>`);
fs.writeFileSync(path.join(out, "lab.html"), withChat(lab));
fs.writeFileSync(path.join(out, "index.html"), withChat(html));

// The archive page: the same page in archive mode, at /archive/, so its
// paths point at the site's root. It's written OUTSIDE the site folder on
// purpose: worker/archive-gate.js bundles it and only hands it out after the
// password, so it can never be fetched as a plain file.
let archive = html
  .replace(/(href|src)="(?!https?:|\/|#|data:)([^"]+)"/g, '$1="/$2"')
  .replace(/data-media="\/?media\/"/, 'data-media="/media/"')
  .replace(/data-words="(?!\/)([^"]+)"/, 'data-words="/$1"')
  .replace(/<script src="(\/game\.[^"]*)"/, '<script src="$1" data-archive')
  .replace(/<title>[^<]*<\/title>/, "<title>Unstruck – archive</title>")
  .replace("<head>", '<head>\n  <meta name="robots" content="noindex">');
if (!archive.includes("data-archive")) throw new Error("build-unstruck: couldn't make the archive page");
fs.writeFileSync(path.join(root, "dist", "archive.html"), archive);

// The current build, which an open tab checks now and then (see "New
// version" in client/daily-pick.js) to reload itself onto a newer one.
fs.writeFileSync(path.join(out, "version.json"), JSON.stringify({ game: version["game.js"], css: version["game.css"] }));

// Cache: the page itself always fresh, everything else (versioned) for a year.
fs.writeFileSync(path.join(out, "_headers"), [
  "/",
  "  Cache-Control: no-cache",
  "/index.html",
  "  Cache-Control: no-cache",
  "/lab",
  "  Cache-Control: no-cache",
  "/version.json",
  "  Cache-Control: no-store",
  "/*.js",
  "  Cache-Control: public, max-age=31536000",
  "/*.css",
  "  Cache-Control: public, max-age=31536000",
  ...["/sw.js", "/game.js", "/game.css", "/unstruck.css"].flatMap(f => [f, "  ! Cache-Control", "  Cache-Control: no-cache"]),
  ""
].join("\n"));

console.log(`Unstruck built in ${path.relative(root, out)} for ${site}`);
