// worker/archive-gate.js: the server code on the Unstruck site (the archive
// gate here, and the leaderboard's /api/ in leaderboard.js).
//
// The game itself is plain files (dist/unstruck), served straight by
// Cloudflare. This Worker only runs for addresses that aren't one of those
// files, which is how /archive reaches it: the archive page is NOT among the
// site's files. It's bundled in here (dist/archive.html, made by
// scripts/build-unstruck.js), so the only way to get it is past this check.
//
// The password is a Cloudflare secret named ARCHIVE_PASSWORD (Workers &
// Pages > play > Settings > Variables and Secrets). Any username works.
// Without the secret set, the archive stays shut.

import { EmailMessage } from "cloudflare:email";
import archivePage from "../dist/archive.html";
import { handleApi, Leaderboard, netTag, easternDate, easternWeek } from "./leaderboard.js";
import { TOURNEY_WEEKS } from "./events.js";

// The leaderboard's Durable Object class has to be exported from here.
export { Leaderboard };

export default {
  // Every Monday (see "triggers" in wrangler.jsonc): last week's report by email.
  // Every 15 minutes: the daily reminders (each player once a puzzle, from 9 AM their time).
  async scheduled(event, env, ctx) {
    if (event.cron === "7 13 * * 1") ctx.waitUntil(weeklyReport(env).catch(e => console.log("weekly report failed:", e && e.message)));
    else {
      const stub = env.LEADERBOARD.get(env.LEADERBOARD.idFromName("global"));
      ctx.waitUntil(stub.remindTick().catch(e => console.log("reminders failed:", e && e.message)));
    }
  },
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith("/api/")) return handleApi(request, env);
    if (pathname === "/admin" || pathname === "/admin/") return admin(request, env);
    const file = pathname.match(/^\/(game|unstruck)\.[0-9a-f]{8}\.(js|css)$/);
    if (file && env.ASSETS) return currentFile(request, env, `/${file[1]}.${file[2]}`);
    if (pathname !== "/archive" && pathname !== "/archive/") {
      return page(404, "Page not found", `<p>There's nothing here.</p>`);
    }
    // A Secret or a plain-text variable named ARCHIVE_PASSWORD both work.
    const password = (env.ARCHIVE_PASSWORD || "").trim();
    if (!password) {
      return page(503, "The archive isn't open yet", `<p>The archive's password hasn't been set up on Cloudflare yet.</p>
        <p class="small">For the site's owner: in Cloudflare, open Workers &amp; Pages &rarr; play &rarr; Settings &rarr; <b>Variables and Secrets</b> (not the one under Build), add a <b>Secret</b> named <b>ARCHIVE_PASSWORD</b>, and deploy.</p>`);
    }
    if (!passwordOk(request, password)) {
      return page(401, "Archive password needed", `<p>The archive needs a password. Reload the page to enter it (any username works).</p>`,
        { "WWW-Authenticate": 'Basic realm="Unstruck archive", charset="UTF-8"' });
    }
    return new Response(archivePage, {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" }
    });
  }
};

// The game's files carry their version in the name (game.1a2b3c4d.js). While an
// update is going out, the page and its files can come from different versions
// for a few seconds, and then the named file isn't there: hand out the current
// one instead, which the browser mustn't keep under that name.
async function currentFile(request, env, name) {
  const res = await env.ASSETS.fetch(new Request(new URL(name, request.url)));
  const headers = new Headers(res.headers);
  headers.delete("ETag");
  headers.set("Cache-Control", "no-store");
  return new Response(res.body, { status: res.status, headers });
}

// A small web page (not plain text, which some phone browsers download
// instead of showing).
function page(status, title, body, headers = {}) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${title} – Unstruck</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0e1520;color:#eef1f5;
font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;padding:24px;box-sizing:border-box}
main{max-width:360px;text-align:center}h1{font-size:22px;margin:0 0 12px}.small{font-size:14px;opacity:.75}
a{color:#8ec5ff}</style></head><body><main><h1>${title}</h1>${body}<p><a href="/">Play today's Unstruck &rarr;</a></p></main></body></html>`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...headers } });
}

// The browser's sign-in box sends "username:password" in the Authorization header.
function passwordOk(request, password) {
  const header = request.headers.get("Authorization") || "";
  if (!header.startsWith("Basic ")) return false;
  let given;
  try {
    const decoded = new TextDecoder().decode(Uint8Array.from(atob(header.slice(6)), c => c.charCodeAt(0)));
    given = decoded.slice(decoded.indexOf(":") + 1);
  } catch (e) {
    return false;
  }
  return sameText(given, password);
}

// Compares in the same time whatever the input, so the password can't be
// guessed letter by letter from how quickly a wrong one is refused.
function sameText(a, b) {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

// ---- /admin: the leaderboard's scores, for the site's owner ----------------
// Open to view: the scores (short tags only, never a browser's full id) and
// the stats. Removing a score or sending the report needs the archive
// password, entered once per device: a cookie then keeps it logged in for a
// year (it holds a code made from the password, so changing the password
// logs every device out).
const ADMIN_COOKIE = "unstruck_admin";
async function adminToken(password) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("unstruck-admin-v1"));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, "0")).join("");
}
async function adminLoggedIn(request, password) {
  if (!password) return false;
  if (passwordOk(request, password)) return true;
  const got = (request.headers.get("Cookie") || "").split(/;\s*/).find(c => c.startsWith(ADMIN_COOKIE + "="));
  return !!got && sameText(got.slice(ADMIN_COOKIE.length + 1), await adminToken(password));
}
// (Tournament: only in a tournament week; /admin?view=tourney always works.)
// The admin tabs: "" (scores), "key" and "stats"; anything else is the scores.
const adminView = v => (v === "key" || v === "eval" || v === "survey" || v === "notify" || v === "bugs" || v === "tourney" ? v : v === "stats" ? "key" : "");
const adminHref = v => (adminView(v) ? `/admin?view=${adminView(v)}` : "/admin");
function adminTabs(on, loggedIn) {
  const tab = (v, label) => `<a href="${adminHref(v)}" style="text-decoration:none;padding:6px 12px;border-radius:999px;${v === on ? "background:#f1ece2;color:#1b1a18" : "color:#f1ece2;border:1px solid #34312d"}">${label}</a>`;
  return `<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 14px">${tab("key", "Key stats")}${tab("eval", "Evaluation")}${tab("", "Scores")}${tab("survey", "Survey")}${tab("notify", "Notifications")}${tab("bugs", "Bugs")}${TOURNEY_WEEKS[easternWeek()] || on === "tourney" ? tab("tourney", "Tournament") : ""}${adminLoginBar(loggedIn, on)}</div>`;
}
function adminLogin(status, message, back = "") {
  return page(status, "Admin log in", `${message ? `<p>${message}</p>` : ""}
    <form method="post" action="/admin" style="display:flex;flex-direction:column;gap:10px;margin:14px 0">
      <input type="hidden" name="action" value="login"><input type="hidden" name="back" value="${adminView(back)}">
      <input type="password" name="password" autocomplete="current-password" placeholder="Archive password" aria-label="Archive password" required
        style="font:inherit;padding:10px 12px;border-radius:10px;border:1px solid #55606e;background:#16202e;color:inherit">
      <button style="font:inherit;font-weight:700;padding:10px;border:0;border-radius:10px;background:#eef1f5;color:#0e1520">Log in</button>
    </form>
    <p class="small">Only needed to remove scores or send the report. This device then stays logged in for a year.</p>
    <p><a href="${adminHref(back)}">Back to the admin page</a></p>`);
}
async function admin(request, env) {
  const password = (env.ARCHIVE_PASSWORD || "").trim();
  const stub = env.LEADERBOARD.get(env.LEADERBOARD.idFromName("global"));
  const url = new URL(request.url);
  const loggedIn = await adminLoggedIn(request, password);
  if (request.method === "POST") {
    const form = await request.formData();
    const back = adminView(form.get("back"));
    if (form.get("action") === "login") {
      if (!password) return adminLogin(503, "The password isn't set up yet (ARCHIVE_PASSWORD in Cloudflare).", back);
      if (!sameText(String(form.get("password") || ""), password)) return adminLogin(401, "That password didn't work.", back);
      return new Response(null, { status: 303, headers: { Location: url.origin + adminHref(back),
        "Set-Cookie": `${ADMIN_COOKIE}=${await adminToken(password)}; Path=/admin; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict` } });
    }
    if (form.get("action") === "logout") {
      return new Response(null, { status: 303, headers: { Location: url.origin + adminHref(back),
        "Set-Cookie": `${ADMIN_COOKIE}=; Path=/admin; Max-Age=0; HttpOnly; Secure; SameSite=Strict` } });
    }
    if (!loggedIn) return adminLogin(401, "Log in first to remove scores or send the report.", back);
    // Bugs tab: mark a report fixed (or not).
    if (form.get("action") === "bug") {
      const id = Number(form.get("id"));
      if (Number.isInteger(id)) await stub.bugDone(id, form.get("done") === "1");
      return Response.redirect(`${url.origin}/admin?view=bugs`, 303);
    }
    // Tournament tab: St Klause plays the unplayed matches of players with 0 or 1 played (or undo).
    if (form.get("action") === "tourney-sk" || form.get("action") === "tourney-ff") {
      const res = await stub.tourneyAdminDo((form.get("action") === "tourney-ff" ? "ff-" : "") + String(form.get("do")), /staging/.test(url.hostname));
      return Response.redirect(`${url.origin}/admin?view=tourney&sk=${res.error ? encodeURIComponent(res.error) : "ok"}`, 303);
    }
    if (form.get("action") === "report") {
      let res;
      try { res = await weeklyReport(env); } catch (e) { res = { error: e && e.message || "Sending failed." }; }
      return page(200, "Weekly report", res.ok ? `<p>Sent: <b>${String(res.subject).replace(/</g, "&lt;")}</b>. Check your inbox (and spam, the first time).</p><p><a href="/admin?view=key">Back</a></p>` : `<p>Not sent: ${String(res.error).replace(/</g, "&lt;")}</p><p><a href="/admin?view=key">Back</a></p>`);
    }
    if (form.get("game") === "speed") await stub.adminRemoveSpeed(String(form.get("day")), String(form.get("device")));
    else await stub.adminRemove(String(form.get("day")), String(form.get("device")));
    return Response.redirect(`${url.origin}/admin`, 303);
  }
  if (url.searchParams.get("view") === "login") return adminLogin(200, "", url.searchParams.get("back"));
  if (url.searchParams.get("view") === "key" || url.searchParams.get("view") === "stats") return adminKey(stub, loggedIn);
  if (url.searchParams.get("view") === "eval") return adminKey(stub, loggedIn, true);
  if (url.searchParams.get("view") === "survey") return adminSurvey(stub, loggedIn);
  if (url.searchParams.get("view") === "notify") return adminNotify(stub, loggedIn);
  if (url.searchParams.get("view") === "bugs") return adminBugs(stub, loggedIn);
  if (url.searchParams.get("view") === "tourney") return adminTourney(stub, loggedIn, /staging/.test(url.hostname), url.searchParams.get("sk") || "");
  const days = [easternDate(), easternDate(-1), easternDate(-2)];
  const data = await stub.adminList(days);
  const weeks = [easternWeek(), easternWeek(-1)];
  const speed = await stub.adminSpeed(weeks);
  const esc = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const time = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
  // Old rows kept the raw address; tag those the same way as new ones.
  const net = async ip => (await netTag(ip)).slice(0, 6);
  // Which browsers and networks show up on more than one score (any day).
  // (Different browsers, not scores: one person playing two days is one browser.)
  const daily = Object.values(data).flat(), weekly = Object.values(speed).flat();
  const netDevs = {};
  for (const r of daily) { r.net = await net(r.ip); (netDevs[r.net] ||= new Set()).add(r.device); }
  for (const r of weekly) r.net = await net(r.ip);
  const nets = Object.fromEntries(Object.entries(netDevs).map(([k, v]) => [k, v.size]));
  let html = "";
  for (const day of days) {
    const rows = data[day];
    html += `<h2>${day} <small>${rows.length} scores</small></h2><table><tr><th>#</th><th>Name</th><th>Grids</th><th>Guesses</th><th>Time</th><th>Browser</th><th>Network</th><th>Sent (ET)</th><th></th></tr>`;
    rows.forEach((r, i) => {
      const fast = r.timeMs / r.guesses < 5000;
      const sent = new Date(r.at).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
      html += `<tr class="${fast ? "fast" : ""}${r.ranked ? "" : " off"}"><td>${i + 1}</td><td>${esc(r.name || "—")}${r.ranked ? "" : ' <span class="tag">not ranked</span>'}</td><td>${esc(r.grids)}</td><td>${r.guesses}</td><td>${time(r.timeMs)}</td>
        <td><code>${esc(r.device.slice(0, 6))}</code></td><td><code class="${nets[r.net] > 1 ? "dup" : ""}">${r.net}</code></td><td>${sent}</td>
        <td>${loggedIn ? `<form method="post" onsubmit="return confirm('Remove this score?')"><input type="hidden" name="day" value="${day}"><input type="hidden" name="device" value="${esc(r.device)}"><button>Remove</button></form>` : ""}</td></tr>`;
    });
    html += "</table>";
  }
  // The weekly event (Speed, Survival, Climb): this week and last, in that week's board order.
  html += `<h1 style="margin-top:30px">Weekly event: this week and last</h1>`;
  for (const week of weeks) {
    const rows = speed[week];
    html += `<h2>Week of ${week} <small>${rows.length} runs</small></h2><table><tr><th>#</th><th>Name</th><th>Grids solved</th><th>Guesses</th><th>Time</th><th>Browser</th><th>Network</th><th>Sent (ET)</th><th></th></tr>`;
    rows.forEach((r, i) => {
      const fast = r.solved > 0 && r.timeMs / r.solved < 6000;
      const sent = new Date(r.at).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit" });
      html += `<tr class="${fast ? "fast" : ""}${r.ranked ? "" : " off"}"><td>${i + 1}</td><td>${esc(r.name || "—")}${r.ranked ? "" : ' <span class="tag">not ranked</span>'}</td><td>${r.solved}</td><td>${r.guesses}</td><td>${time(r.timeMs)}</td>
        <td><code>${esc(r.device.slice(0, 6))}</code></td><td><code class="${nets[r.net] > 1 ? "dup" : ""}">${r.net}</code></td><td>${sent}</td>
        <td>${loggedIn ? `<form method="post" onsubmit="return confirm('Remove this run?')"><input type="hidden" name="game" value="speed"><input type="hidden" name="day" value="${week}"><input type="hidden" name="device" value="${esc(r.device)}"><button>Remove</button></form>` : ""}</td></tr>`;
    });
    html += "</table>";
  }
  const body = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Unstruck admin</title>
<style>body{margin:0;padding:16px;background:#1b1a18;color:#f1ece2;font:14px/1.4 -apple-system,Segoe UI,Roboto,Arial,sans-serif}h1{font-size:20px}h2{font-size:16px;margin:22px 0 6px}small{opacity:.6;font-weight:400}
table{border-collapse:collapse;width:100%;font-size:13px}td,th{padding:5px 6px;border-bottom:1px solid #34312d;text-align:left;white-space:nowrap}th{opacity:.6;font-weight:600}
tr.fast td{background:rgba(229,72,77,.18)}tr.off td{opacity:.55}.tag{font-size:11px;background:#57524b;padding:1px 5px;border-radius:4px}code{font-size:12px}code.dup{background:#e8b83a;color:#1c1b19;padding:1px 4px;border-radius:4px}button{background:#e5484d;color:#fff;border:0;border-radius:6px;padding:4px 8px}
.key{opacity:.7;font-size:13px}.wrap{overflow-x:auto}</style></head><body>${adminTabs("", loggedIn)}<h1>Unstruck leaderboard: last 3 days</h1>
<p class="key">Red rows: under 5 seconds per guess. A yellow network tag: Daily scores from more than one browser came from that network in these 3 days (one person on several browsers, or a shared home or office network). Browser is the same 6 letters every day for the same browser. Not ranked: a new browser on a network that sent a score in the 30 minutes before, or a day with a lost grid after a player's first 3 days (kept off the public board automatically). For Speed, red means under 6 seconds per solved grid.</p>
<div class="wrap">${html}</div></body></html>`;
  return new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

// Logged in or not, at the end of the admin tabs.
// ---- /admin?view=survey: the in-game survey (players' own words: log in first) ----
const SURVEY_RATINGS = [["fun", "Enjoyed it"], ["hard", "How hard (1 too easy, 5 too hard)"], ["again", "Will come back"], ["clear", "Easy to understand"], ["g1", "Grid 1"], ["g2", "Grid 2"], ["g3", "Grid 3"]];
const SURVEY_TEXTS = [["whyno", "Main reason not coming back"], ["reasons", "Why come back, or not"], ["wish", "Wishes"], ["whynot", "Why not fun"], ["back", "What would bring them back"], ["liked", "Liked"], ["disliked", "Didn't like"], ["missing", "Missing"], ["keeps", "What keeps them coming"]];
// The daily notification: how many have it on, and what the offer does.
async function adminNotify(stub, loggedIn) {
  const [ev, rem] = await Promise.all([stub.adminNotifyTable(), stub.remindStats().catch(() => ({}))]);
  const cell = (ans, plat, who) => ev[`${ans}-${plat}-${who}`] || 0;
  const rows = [["android", "Android"], ["iphone", "iPhone"], ["other", "Computer / other"], ["unknown", "Phone not known"]].flatMap(([plat, pl]) => [["new", "new players"], ["regular", "regulars"]].map(([who, wl]) => [`${pl}, ${wl}`, cell("yes", plat, who), cell("email", plat, who), cell("no", plat, who)]));
  const tot = i => rows.reduce((t, r) => t + r[i], 0);
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Unstruck notifications</title>
<style>body{margin:0;padding:16px;background:#1b1a18;color:#f1ece2;font:14px/1.45 -apple-system,Segoe UI,Roboto,Arial,sans-serif}h1{font-size:20px}.muted{opacity:.6}
table{border-collapse:collapse;width:100%;max-width:560px;font-size:15px}td,th{padding:9px 8px;border-bottom:1px solid #34312d;text-align:left}th{opacity:.6;font-weight:600}td.n,th.n{text-align:right}tr.t td{font-weight:800;border-top:2px solid #4a4640}</style></head><body>${adminTabs("notify", loggedIn)}
<h1>Daily reminder: yes or no?</h1>
<table><tr><th></th><th class="n">Yes (notifications)</th><th class="n">Yes (email)</th><th class="n">No</th></tr>
${rows.map(r => `<tr><td>${r[0]}</td><td class="n">${r[1]}</td><td class="n">${r[2]}</td><td class="n">${r[3]}</td></tr>`).join("")}
<tr class="t"><td>All</td><td class="n">${tot(1)}</td><td class="n">${tot(2)}</td><td class="n">${tot(3)}</td></tr></table>
<p class="muted" style="max-width:560px">People (browsers), from every answer on record. No = tapped Hide or Not interested, or the phone's Don't Allow. New = on their first day. Before Dec 11 the phone wasn't noted: it's worked out where it can be (from the push address, or iPhone-only steps), else "Phone not known". Notifications on now: <b>${rem.push || 0}</b> · email reminders on: <b>${rem.active || 0}</b>.</p>
</body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

// ---- /admin?view=bugs: players' bug reports (their own words: log in first) ----
const BUG_KINDS = { broken: "Something didn't work", wrong: "Wrong answer or clue", looks: "Looks off", other: "Other" };
async function adminBugs(stub, loggedIn) {
  const esc = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const head = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Unstruck bugs</title>
<style>body{margin:0;padding:16px;background:#1b1a18;color:#f1ece2;font:14px/1.45 -apple-system,Segoe UI,Roboto,Arial,sans-serif}h1{font-size:20px}.muted{opacity:.6}
.q{background:#24221f;border:1px solid #34312d;border-radius:10px;padding:10px 12px;margin:8px 0;max-width:720px}.q.done{opacity:.5}.tag{font-size:11px;background:#3a3631;border-radius:4px;padding:1px 6px;margin-left:6px}
.txt{white-space:pre-wrap;margin:6px 0;font-size:15px}.info{font-size:12px;opacity:.6;word-break:break-word}button{font:inherit;font-size:12px;color:inherit;background:#34312d;border:0;border-radius:6px;padding:3px 10px;cursor:pointer}</style></head><body>${adminTabs("bugs", loggedIn)}<h1>Bug reports</h1>`;
  const html = body => new Response(head + body + `</body></html>`, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
  if (!loggedIn) return html(`<p>Players' reports are only shown when you're logged in.</p>`);
  const rows = await stub.adminBugs(), BC = await stub.adminBugCounts();
  const open = rows.filter(r => !r.done).length;
  const when = at => new Date(at).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return html(`<p class="muted">${BC.n} reports, ${BC.open} not marked fixed.${BC.n > rows.length ? ` Showing the newest ${rows.length}.` : ""} Newest first. Times are New York.</p>` + (rows.map(r => `<div class="q${r.done ? " done" : ""}">
    <div class="muted">${when(r.at)} · ${esc(BUG_KINDS[r.kind] || r.kind)} · ${r.played} days played<span class="tag">${esc(r.device)}</span>${r.done ? `<span class="tag">fixed</span>` : ""}</div>
    <div class="txt">${esc(r.text)}</div>
    ${r.contact ? `<div>Contact: <b>${esc(r.contact)}</b></div>` : ""}
    <div class="info">${esc(r.info)}</div>
    <form method="post" action="/admin" style="margin-top:6px"><input type="hidden" name="action" value="bug"><input type="hidden" name="id" value="${r.id}"><input type="hidden" name="done" value="${r.done ? "0" : "1"}"><button>${r.done ? "Mark not fixed" : "Mark fixed"}</button></form>
  </div>`).join("") || `<p>No reports yet.</p>`));
}

async function adminSurvey(stub, loggedIn) {
  const esc = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const head = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Unstruck survey</title>
<style>body{margin:0;padding:16px;background:#1b1a18;color:#f1ece2;font:14px/1.45 -apple-system,Segoe UI,Roboto,Arial,sans-serif}h1{font-size:20px}h2{font-size:16px;margin:22px 0 8px}.muted{opacity:.6}
table{border-collapse:collapse;width:100%;font-size:13px}td,th{padding:6px;border-bottom:1px solid #34312d;text-align:left;vertical-align:top}th{opacity:.6;font-weight:600}.wrap{overflow-x:auto}.q{background:#24221f;border:1px solid #34312d;border-radius:10px;padding:8px 10px;margin:6px 0}.tag{font-size:11px;background:#3a3631;border-radius:4px;padding:1px 6px;margin-left:6px;opacity:.85}</style></head><body>${adminTabs("survey", loggedIn)}<h1>Survey</h1>`;
  if (!loggedIn) return new Response(head + `<p>Players' answers are only shown when you're logged in.</p></body></html>`, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  // Answers with nothing filled in (sent before empty ones were dropped) aren't shown.
  const rows = (await stub.adminSurveys()).filter(r => Object.keys(r.data).some(k => k !== "days" && k !== "first"));
  const groups = { new: rows.filter(r => r.kind === "new"), regular: rows.filter(r => r.kind === "regular"), survival: rows.filter(r => r.kind === "survival" && r.day < "2026-12-28"), survival2: rows.filter(r => r.kind === "survival2" || (r.kind === "survival" && r.day >= "2026-12-28")) };
  const avg = (list, k) => { const v = list.map(r => r.data[k]).filter(x => typeof x === "number" && x > 0); return v.length ? (v.reduce((a, b) => a + b, 0) / v.length).toFixed(1) + ` <span class="muted">(${v.length})</span>` : "–"; };
  const count = (list, k, v) => list.filter(r => r.data[k] === v).length;
  const wants = list => { const c = {}; list.forEach(r => (r.data.want || []).forEach(w => { c[w] = (c[w] || 0) + 1; })); return Object.entries(c).sort((a, b) => b[1] - a[1]).map(([w, n]) => `${esc(w)} <b>${n}</b>`).join(" · ") || "–"; };
  const C = await stub.adminSurveyCounts(), surveyTotal = await stub.adminSurveyTotal();
  const c = (k, f) => C[k]?.[f] || 0;
  // Who saw it, said no, said yes then left, or sent answers (browsers, all time).
  let html = `<h2>Who answered</h2><div class="wrap"><table><tr><th></th><th>Asked</th><th>Enjoyed it: yes / not really</th><th>One tap: yes / maybe / no</th><th>Said no</th><th>Said yes</th><th>Left it (Not now)</th><th>Sent answers</th></tr>` +
    [["new", "New players"], ["regular", "Regulars"], ["survival2", "New Survival"], ["survival", "Old Survival"]].map(([k, l]) => `<tr><td>${l}</td><td>${c(k, "shown")}</td><td>${k.startsWith("survival") ? "–" : `${c(k, "enjoyyes")} / ${c(k, "enjoyno")}`}</td><td>${c(k, "tapyes")} / ${c(k, "tapmaybe")} / ${c(k, "tapno")}</td><td>${c(k, "decline")}</td><td>${c(k, "accept")}</td><td>${c(k, "skip")}</td><td>${c(k, "sent")}</td></tr>`).join("") +
    `</table></div><p class="muted">Counts browsers. "Asked" started counting with the survey; "Said no / yes" from the yes/no question onward. Empty sends count as "Not now". From Dec 10 the question is one tap: new players "Will you play again tomorrow?", regulars "Will you keep playing?" (yes = every day, maybe = sometimes), Survival "Did you enjoy it?". Then "Tell us more" (Said yes) opens the full questions.</p>`;
  html += `<h2>Answers</h2><div class="wrap"><table><tr><th></th><th>New players (day 1)</th><th>Regulars</th></tr><tr><td>Answers</td><td>${groups.new.length}</td><td>${groups.regular.length}</td></tr>`;
  for (const [k, l] of SURVEY_RATINGS) html += `<tr><td>${l}</td><td>${avg(groups.new, k)}</td><td>${avg(groups.regular, k)}</td></tr>`;
  const times = list => ["1-3", "4-10", "10+"].map(v => `${v}: <b>${count(list, "times", v)}</b>`).join(" · ");
  html += `<tr><td>Says they've played</td><td>–</td><td>${times(groups.regular)}</td></tr>`;
  html += `<tr><td>Picked (what would bring them back / make it better)</td><td>${wants(groups.new)}</td><td>${wants(groups.regular)}</td></tr></table></div>`;
  html += `<p class="muted">Ratings are 1–5. New players are asked after their first day; regulars after their 4th day.${surveyTotal > 500 ? ` Counted from the newest 500 of ${surveyTotal} saved answers.` : ""}</p>`;
  for (const [k, title, note] of [["survival2", "New Survival (1 life, from Dec 28)", "Asked once per player, also those who answered about the old one."], ["survival", "Old Survival (3 lives)", "Asked once per player, after their first run."]]) {
    const taps = ["tapyes", "tapmaybe", "tapno"].map(x => c(k, x)), tapped = taps[0] + taps[1] + taps[2];
    html += `<h2>${title}</h2><p class="muted">${note}</p>
<div class="wrap"><table><tr><th>Yes</th><th>It was OK</th><th>Not really</th><th>Answers</th></tr><tr>${taps.map(n => `<td><b>${n}</b>${tapped ? ` <span class="muted">${Math.round((n / tapped) * 100)}%</span>` : ""}</td>`).join("")}<td>${tapped}</td></tr></table></div>
<p>From "More questions", rated 1–5: <b>${avg(groups[k], "fun")}</b></p>` +
      groups[k].filter(r => r.data.wish).map(r => `<div class="q"><div class="muted">${esc(r.day)} · ${r.played} days played<span class="tag">${esc(r.device)}</span></div>${esc(r.data.wish)}</div>`).join("");
  }
  // Every answer, with how much that player has played (now, not just when they answered).
  const since = d => d ? Math.round((Date.parse(r0day) - Date.parse(d)) / 86400000) + 1 : "–";
  const r0day = easternDate();
  const n = v => (typeof v === "number" ? v : "–");
  html += `<h2>Each answer</h2><div class="wrap"><table><tr><th>Answered</th><th>Who</th><th>Days played</th><th>Days since first seen</th><th>Enjoyed?</th><th>Back tomorrow?</th><th>Says played</th><th>Enjoy</th><th>Hard</th><th>Come back</th><th>Picked</th><th>Wish / why not</th></tr>` +
    rows.filter(r => Object.keys(r.data).some(k => !["days", "first", "enjoyed", "next"].includes(k))).map(r => `<tr><td>${esc(r.day)}</td><td>${r.kind === "new" ? "New" : r.kind.startsWith("survival") ? "Survival" : "Regular"}<span class="tag">${esc(r.device)}</span></td><td>${r.played ?? r.data.days ?? "–"}${r.played != null && r.data.days != null && r.played !== r.data.days ? ` <span class="muted">(${r.data.days} then)</span>` : ""}</td><td>${since(r.data.first)}</td><td>${r.data.enjoyed === "yes" ? "Yes" : r.data.enjoyed === "no" ? "<b>Not really</b>" : "–"}</td><td>${{ yes: "Yes", maybe: "Maybe", no: "<b>No</b>" }[r.data.next] || "–"}</td><td>${esc(r.data.times || "–")}</td><td>${n(r.data.fun)}</td><td>${n(r.data.hard)}</td><td>${n(r.data.again)}</td><td>${esc((r.data.want || []).join(", ")) || "–"}</td><td>${esc(r.data.wish || "")}${r.data.whynot ? `${r.data.wish ? "<br>" : ""}<span class="muted">Why not:</span> ${esc(r.data.whynot)}` : ""}</td></tr>`).join("") + `</table></div>
    <p class="muted">Only answers with more than the two quick taps (ratings, picks or something written). The quick taps alone are counted in "Who answered" at the top.</p>`;
  const texts = rows.filter(r => SURVEY_TEXTS.some(([k]) => k !== "wish" && r.data[k]));
  if (texts.length) {
    html += `<h2>Other things they wrote</h2>`;
    for (const r of texts) html += `<div class="q"><div class="muted">${esc(r.day)} · ${r.kind === "new" ? "new player" : "regular"}<span class="tag">${esc(r.device)}</span></div>${SURVEY_TEXTS.filter(([k]) => k !== "wish" && r.data[k]).map(([k, l]) => `<div><span class="muted">${l}:</span> ${esc(r.data[k])}</div>`).join("")}</div>`;
  }
  return new Response(head + html + `</body></html>`, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

function adminLoginBar(loggedIn, back) {
  back = adminView(back);
  const field = back ? `<input type="hidden" name="back" value="${back}">` : "";
  return loggedIn
    ? `<form method="post" action="/admin" style="margin:0 0 0 auto;display:flex;align-items:center;gap:8px"><input type="hidden" name="action" value="logout">${field}<span style="opacity:.6;font-size:13px">Logged in</span><button style="background:transparent;color:inherit;border:1px solid #34312d;border-radius:999px;padding:5px 10px;font:inherit;font-size:13px;font-weight:600">Log out</button></form>`
    : `<a href="/admin?view=login${back ? "&back=" + back : ""}" style="margin-left:auto;align-self:center;color:#f1ece2;font-size:13px">Log in</a>`;
}

// ---- /admin?view=tourney: the week's Tournament, in numbers --------------------
async function adminTourney(stub, loggedIn, testSite, skMsg = "") {
  const T = await stub.tourneyAdmin(testSite);
  const SK = loggedIn && T?.drawn ? await stub.tourneyPlan(testSite) : null;
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "–");
  const short = d => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  const row = (label, value, note = "") => `<tr><td>${label}</td><td><b>${value}</b></td><td class="key">${note}</td></tr>`;
  const body = !T ? `<p>No tournament this week.</p>` : !T.drawn ? `<p>Tournament #${T.number}: not drawn yet (the draw happens the first time anyone opens it on Monday).</p>` : `
<h1>Tournament #${T.number} <span class="key">(week of ${short(T.week)})</span></h1>
<table>
${row("In the field", T.field, "drawn Monday: played Sunday's Daily and one other day the week before")}
${T.late ? row("Late replacements", T.late, "took over a removed player's spot after Monday") : ""}
${row("Played at least one match", T.playedAny, `${pct(T.playedAny, T.field + (T.late || 0))} of everyone in it (free grids as a stand-in don't count)`)}
${row("Played all 3 Monday matches", T.playedAll1, pct(T.playedAll1, T.field + (T.late || 0)))}
${T.round2Matches ? row("Played all 3 Friday matches", T.playedAll2, "") : ""}
${row("Opted out", T.optedOut, "")}
${row("Out (taken out of the tournament)", T.idle, T.dayNo >= 3 ? `${T.idle - (T.idleLater || 0)} no match by Wednesday, ${T.idleLater || 0} removed later (fewer than 2 Monday matches, close-out, St Klause)` : "checked from Thursday")}
${row("Still in", T.stillIn, "")}
${row("Matches", T.matches, `${T.matchesDone} done (both played)`)}
${row("Matches played (scores sent)", T.plays, T.freeGrids ? `+ ${T.freeGrids} free grids by stand-ins` : "")}
</table>
${SK ? `<h2>Play the unplayed matches for them</h2>
${skMsg ? `<p><b>${skMsg === "ok" ? "Done." : String(skMsg).replace(/</g, "&lt;")}</b></p>` : ""}
<p class="key">${SK.players} players still in have played 0 or 1 matches; ${SK.moves.length} of their matches wait to be played${SK.off.length ? ` (and ${SK.off.length} where both sides are such players would be called off)` : ""}. ${SK.sk ? `All of them would go to <b>${String(SK.name).replace(/</g, "&lt;")}</b> as free grids (no points for him). Each opponent sees his name once; any further match against him shows a made-up name.` : `Couldn't find exactly one tournament player named "${String(SK.name).replace(/</g, "&lt;")}".`}</p>
${SK.done ? `<form method="post" action="/admin"><input type="hidden" name="action" value="tourney-sk"><input type="hidden" name="do" value="undo"><button style="font:inherit;padding:8px 14px;border-radius:8px">Undo (give them back)</button></form>`
  : SK.sk && (SK.moves.length || SK.off.length) ? `<form method="post" action="/admin" onsubmit="return confirm('Give these ${SK.moves.length} matches to ${String(SK.name).replace(/'/g, "")}?')"><input type="hidden" name="action" value="tourney-sk"><input type="hidden" name="do" value="assign"><button style="font:inherit;font-weight:700;padding:8px 14px;border-radius:8px;background:#f1ece2;color:#1b1a18;border:0">Give them to ${String(SK.name).replace(/</g, "&lt;")}</button></form>` : ""}` : ""}
${SK?.ff ? `<h2>Close out round 1</h2>
<p class="key">Players still in with 0 or 1 matches played are kicked out (${SK.ff.kick.length}). A player with 2 played loses the match they haven't played (${SK.ff.lose}). A match where one side played and the other didn't is a win for the side that played, and a match nobody played (both sides owe it: ${SK.ff.off}) is a loss for both. ${SK.ff.seats} places get decided this way.</p>
${SK.ff.done ? `<form method="post" action="/admin"><input type="hidden" name="action" value="tourney-ff"><input type="hidden" name="do" value="undo"><button style="font:inherit;padding:8px 14px;border-radius:8px">Undo (back to how it was)</button></form>`
  : SK.ff.seats || SK.ff.off || SK.ff.kick.length ? `<form method="post" action="/admin" onsubmit="return confirm('Kick out ${SK.ff.kick.length} players and decide ${SK.ff.seats} matches?')"><input type="hidden" name="action" value="tourney-ff"><input type="hidden" name="do" value="assign"><button style="font:inherit;font-weight:700;padding:8px 14px;border-radius:8px;background:#f1ece2;color:#1b1a18;border:0">Close out round 1</button></form>` : ""}` : ""}
<h2>How many matches each player has played</h2>
<table><tr><th>Played</th><th>Players</th></tr>
${T.progress.map(g => `<tr><td>${g.played} of ${g.total}${g.total - g.played ? ` <span class="key">(${g.total - g.played} to go)</span>` : ""}</td><td><b>${g.names.length}</b>${loggedIn ? `<div class="key">${g.names.map(n => String(n).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])).join(", ")}</div>` : ""}</td></tr>`).join("") || `<tr><td colspan="2">None yet.</td></tr>`}
</table>${loggedIn ? "" : `<p class="key">Names show when you're logged in.</p>`}
<h2>Per day</h2>
<table><tr><th>Day</th><th>Matches played</th><th>Players</th><th>Free grids</th></tr>
${T.perDay.map(d => `<tr><td>${short(d.day)}</td><td>${d.plays}</td><td>${d.players}</td><td>${d.free || 0}</td></tr>`).join("") || `<tr><td colspan="4">None yet.</td></tr>`}
</table>`;
  return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Unstruck tournament</title>
<style>body{margin:0;padding:16px;background:#1b1a18;color:#f1ece2;font:15px/1.45 -apple-system,Segoe UI,Roboto,Arial,sans-serif}h1{font-size:20px}h2{font-size:16px;margin:20px 0 6px}
table{border-collapse:collapse;width:100%;max-width:620px}td,th{padding:8px;border-bottom:1px solid #34312d;text-align:left;vertical-align:top}th{font-size:12px;opacity:.7}.key{opacity:.65;font-size:13px}</style></head><body>
${adminTabs("tourney", loggedIn)}${body}</body></html>`, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

// ---- /admin?view=key: a few key numbers (the last 7 days) -------------------
// And /admin?view=eval (Evaluation): the tutorial test, the first-day funnel, retention, ads, the survey.
// Kept small on purpose: each look at the admin reads from the same database
// the game uses (with a daily limit), so this reads one week, once per 10 minutes.
async function adminKey(stub, loggedIn, evaluation = false) {
  const K = await stub.keyStats();
  // (Each tab reads only what it shows.)
  const RT = evaluation && await stub.retentionStats();
  const FN = evaluation && await stub.funnelStats();
  const TT = evaluation && await stub.tutorialTest();
  const BV = !evaluation && await stub.bonusVotes();
  const esc = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "–");
  const short = d => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  const days = K.perDay.slice().reverse();
  const sum = k => K.perDay.reduce((a, d) => a + (d[k] || 0), 0);
  const backDays = K.perDay.filter(d => d.backNextDay != null);
  const backN = backDays.reduce((a, d) => a + d.newPlayers, 0), backY = backDays.reduce((a, d) => a + d.backNextDay, 0);
  const ad = K.ads.filter(a => a.ad), noAd = K.ads.find(a => !a.ad);
  const adAll = ad.reduce((t, a) => ({ visitors: t.visitors + a.visitors, played: t.played + a.played, finished: t.finished + a.finished }), { visitors: 0, played: 0, finished: 0 });
  const adRow = (label, a, cls = "") => `<tr${cls ? ` class="${cls}"` : ""}><td>${label}</td><td>${a.visitors}</td><td>${pct(a.played, a.visitors)}</td><td>${pct(a.finished, a.visitors)}</td></tr>`;
  const sv = (t, label) => `<tr><td>${label}</td><td>${t.n}</td><td>${pct(t.enjoyYes, t.enjoyYes + t.enjoyNo)}</td><td>${t.yes} / ${t.maybe} / ${t.no}</td></tr>`;
  const head = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Unstruck ${evaluation ? "evaluation" : "key stats"}</title>
<style>body{margin:0;padding:16px;background:#1b1a18;color:#f1ece2;font:14px/1.45 -apple-system,Segoe UI,Roboto,Arial,sans-serif}h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:22px 0 8px}.muted{opacity:.6}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:8px;max-width:720px}.tile{background:#24221f;border:1px solid #34312d;border-radius:12px;padding:10px 12px}.tile b{display:block;font-size:22px}.tile span{opacity:.65;font-size:12.5px}
table{border-collapse:collapse;width:100%;max-width:720px;font-size:14px}td,th{padding:7px 6px;border-bottom:1px solid #34312d;text-align:right}td:first-child,th:first-child{text-align:left}th{opacity:.6;font-weight:600}tr.dim td{opacity:.6}tr.sum td{font-weight:800;border-top:2px solid #4a4640}.wrap{overflow-x:auto}.steps tr.part td{font-weight:700;padding-top:16px;color:#e8b83a}.steps td:first-child{padding-left:10px}.steps tr.part td:first-child{padding-left:0}.steps .most{color:#ff8a80;font-weight:700}</style></head><body>
${adminTabs(evaluation ? "eval" : "key", loggedIn)}`;
  const keyBody = () => `<h1>Key stats</h1>
<p class="muted">The last 7 days (New York days), ${esc(short(K.from))} to ${esc(short(K.to))}. Updated every 10 minutes.</p>
<div class="tiles">
  <div class="tile"><b>${K.everyone}</b><span>players ever (browsers that opened the game)</span></div>
  <div class="tile"><b>${K.weekPlayers}</b><span>players this week</span></div>
  <div class="tile"><b>${sum("newPlayers")}</b><span>new this week</span></div>
  <div class="tile"><b>${K.multiDay}</b><span>finished on 2+ days this week</span></div>
  <div class="tile"><b>${pct(backY, backN)}</b><span>new players back the next day</span></div>
  <div class="tile"><b>${K.pushOn} + ${K.emailOn}</b><span>reminders on (phone + email)</span></div>
</div>
<h2>Players by day</h2>
<div class="wrap"><table><tr><th>Day</th><th>Players</th><th>New</th><th>Returning</th><th>Finished</th><th>New back next day</th></tr>
${days.map(d => `<tr><td>${esc(short(d.day))}</td><td>${d.players}</td><td>${d.newPlayers}</td><td>${Math.max(0, d.players - d.newPlayers)}</td><td>${d.finished}</td><td>${d.backNextDay == null ? "–" : `${d.backNextDay} (${pct(d.backNextDay, d.newPlayers)})`}</td></tr>`).join("")}
</table></div>
<p class="muted">Players: opened the game or finished that day. Returning: not their first day. New back next day: of that day's new players, how many came back the day after.</p>
<h2>Bonus grids: liked or not</h2>
<div class="wrap"><table><tr><th>Grid</th><th>Like</th><th>Don't like</th><th>Liked</th></tr>
${Object.keys(BV).length ? Object.entries(BV).map(([k, v]) => `<tr><td>${esc({ typed: "Typing", numbers: "Numbers", flags: "Flags", hints: "Hints", arrows: "Arrows" }[k] || k)}</td><td>${v.like}</td><td>${v.nolike}</td><td>${pct(v.like, v.like + v.nolike)}</td></tr>`).join("") : `<tr><td class="muted" colspan="4">No answers yet.</td></tr>`}
</table></div>
<p class="muted">Asked after a bonus grid is solved. One answer per browser a day. All time.</p>
${loggedIn ? `<form method="post" action="/admin" style="margin:18px 0 0"><input type="hidden" name="action" value="report"><input type="hidden" name="back" value="key"><button type="submit">Email me this week's numbers now</button> <span class="muted">(they also come by themselves every Monday morning)</span></form>` : ""}
`;
  // A new player's first day: the rows, and what each is a share of (the first minute: only the players it was recorded for).
  const FIRST_ROWS = [["Went past the welcome card", "welcome"], ["Tapped a word", "tap"], ["Made a guess", "guess"], ["Finished the tutorial", "tutDone"], ["Skipped the tutorial", "tutSkip"], ["Solved grid 1", "g1"], ["Solved grid 2", "g2"], ["Finished all three grids", "finished", "sum"]];
  const firstOf = (x, k, all) => (!["welcome", "tap", "guess"].includes(k) || x.timed === all ? [all] : [x.timed, x.timed ? `${pct(x[k], x.timed)} of ${x.timed}` : "–"]);
  const evalBody = () => `<h1>Evaluation</h1>
<h2>Tutorial test (Reddit ads)</h2>
<p class="muted">Every new player now gets "4 steps": a still welcome card with four short steps (since Jan 1), then grid 1 with its tips, and grid 1's colors on all three grids that day (then one new type of grid a day). Only those from a Reddit ad are counted here. "3 steps" (the same, with the card of Dec 31), "Animated card" (the one before), "No welcome card", "Old" and Tutorial 2 are over; their numbers stay here to compare. Each step: how many got that far, and the share of everyone who got that tutorial. Compare "Finished all three grids". The welcome card, the first tap and the first guess (tutorial guesses count) are recorded from Dec 27: "of" says how many players that is. Under about 200 players each, a difference can be luck. Today is included. Back the next day counts once that day is over. Updated every 10 minutes.</p>
${TT.map(g => {
  const kinds = [["four", "4 steps"], ["card", "3 steps"], ["easy", "Animated card"], ["direct", "No welcome card"], ["old", "Old"], ["solve", "Tutorial 2"]];
  const n = kinds.reduce((a, [k]) => a + g[k].started, 0);
  const cell = (v, of, note = pct(v, of)) => `<td>${v}<br><span class="muted" style="white-space:nowrap">${note}</span></td>`;
  // The card with four steps against another: the difference, the range it's likely in (95%), and what that says.
  const versus = (l, a, an, b, bn) => {
    const share = (v, of) => `<td>${pct(v, of)}<br><span class="muted" style="white-space:nowrap">${v} of ${of}</span></td>`;
    const p = a / an, q = b / bn, d = p - q, r = 1.96 * Math.sqrt(p * (1 - p) / an + q * (1 - q) / bn), pts = x => `${x > 0 ? "+" : ""}${Math.round(100 * x)}`;
    const early = an < 50 || bn < 50;
    return `<tr><td>${l}</td>${share(a, an)}${share(b, bn)}<td>${early ? `<span class="muted">Too early (from 50 players each)</span>` : `<b>${d - r > 0 ? "Better" : d + r < 0 ? "Worse" : "No clear difference"}</b><br><span class="muted">${pts(d)} points (likely ${pts(d - r)} to ${pts(d + r)})</span>`}</td></tr>`;
  };
  const steps = [["Opened the game", "started"], ...FIRST_ROWS];
  return `<details${g.source === "*" ? " open" : ""}><summary style="font-weight:700;margin:14px 0 6px;cursor:pointer">${g.source === "*" ? "All ads together" : g.source ? `Ad: ${esc(g.source)}` : "Ad without a name"} <span class="muted" style="font-weight:400">(${n} ${n === 1 ? "player" : "players"})</span></summary>
${(() => {
    const t = Object.fromEntries(["back", "backOf", "finBack", "finOf", "remind", "remindOn", "finished"].map(k => [k, kinds.reduce((a, [x]) => a + g[x][k], 0)]));
    const say = (v, of) => `<b>${pct(v, of)}</b> (${v} of ${of})`;
    return `<p>All tutorials together, back the next day: ${say(t.finBack, t.finOf)} of those who finished, ${say(t.back - t.finBack, t.backOf - t.finOf)} of those who didn't. Asked for a reminder: ${say(t.remind, t.finished)} of those who finished; ${t.remindOn} turned it on.</p>`;
  })()}
${g.source === "*" ? `<h3 style="font-size:14px;margin:14px 0 6px">Is the card with 4 steps better?</h3>
${[["easy", "Animated card"], ["card", "3 steps"]].map(([k, l]) => `<div class="wrap" style="margin-bottom:10px"><table><tr><th></th><th>4 steps</th><th>${l}</th><th>Result</th></tr>
${versus("Went past the card", g.four.welcome, g.four.timed, g[k].welcome, g[k].timed)}
${versus("Tapped a word", g.four.tap, g.four.timed, g[k].tap, g[k].timed)}
${versus("Finished all three grids", g.four.finished, g.four.started, g[k].finished, g[k].started)}
${versus("Back the next day", g.four.back, g.four.backOf, g[k].back, g[k].backOf)}
</table></div>`).join("")}
<p class="muted">The cards ran one after the other, not side by side. The new font and the new end screens came on Dec 31, so against the animated card, "Back the next day" shows all of that together.</p>
<h3 style="font-size:14px;margin:18px 0 6px">Every step</h3>` : ""}
<div class="wrap"><table><tr><th>Step</th>${kinds.map(([, l]) => `<th>${l}</th>`).join("")}</tr>
${steps.map(([l, k, c]) => `<tr${c ? ` class="${c}"` : ""}><td>${l}</td>${kinds.map(([t]) => (t === "direct" && k === "welcome" ? `<td class="muted">none</td>` : cell(g[t][k], ...firstOf(g[t], k, g[t].started)))).join("")}</tr>`).join("")}
<tr><td>Back the next day</td>${kinds.map(([t]) => cell(g[t].back, g[t].backOf, `${pct(g[t].back, g[t].backOf)} of ${g[t].backOf}`)).join("")}</tr>
${[["Back, if they finished", x => [x.finBack, x.finOf]], ["Back, if they didn't finish", x => [x.back - x.finBack, x.backOf - x.finOf]], ["Asked for a reminder (of those who finished)", x => [x.remind, x.finished]], ["Turned it on (email link tapped, or notifications)", x => [x.remindOn, x.remind]]].map(([l, f]) => `<tr><td>${l}</td>${kinds.map(([t]) => { const [v, of] = f(g[t]); return cell(v, of, `${pct(v, of)} of ${of}`); }).join("")}</tr>`).join("")}
</table></div>
<h3 style="font-size:14px;margin:18px 0 6px">Never tapped a word: how long they stayed</h3>
${(() => {
    const s = g.stay, left = s.n - s.tapped, add = a => a.reduce((x, y) => x + y, 0);
    if (!s.n) return `<p class="muted">Measured from Dec 31: nobody yet.</p>`;
    const row = (l, list, c = "") => `<tr${c}><td>${l}</td>${[...list, add(list)].map(v => cell(v, left)).join("")}</tr>`;
    return `<p class="muted">Measured from Dec 31: ${s.n} players, ${s.tapped} tapped a word, ${left} didn't. Only time with the page in view. Shares are of those who didn't tap.</p>
<div class="wrap"><table><tr><th>Stayed</th><th>Left at 4 steps</th><th>Left at 3 steps</th><th>Left at the animated card</th><th>Left at the grid</th><th>Together</th></tr>
${["Under 3 seconds", "3 to 10 seconds", "10 to 30 seconds", "Over 30 seconds"].map((l, i) => row(l, [s.four[i], s.fresh[i], s.card[i], s.grid[i]])).join("")}
${row("All", [add(s.four), add(s.fresh), add(s.card), add(s.grid)], ' class="sum"')}</table></div>`;
  })()}</details>`;
}).join("")}
<h2>Inside each tutorial, step by step</h2>
<p class="muted">The same ad players, one tutorial at a time, from Dec 27 (afternoon) on. "Got here": how many, and the share of all who opened it. "Left here": this was the last thing they did (or are doing right now). A step in <i>italics</i> is optional.</p>
${[["four", "4 steps", "Hid the tips"], ["card", "3 steps", "Hid the tips"], ["easy", "Animated card", "Hid the tips"], ["direct", "No welcome card", "Hid the tips"], ["old", "Old", "Hid the tips"], ["solve", "Tutorial 2", "Skipped the tutorial"]].map(([k, name, skip]) => {
  const t = TT[0].inside[k], most = Math.max(...t.steps.map(x => (x.key === "g3-solved" ? 0 : x.left)));
  const of = v => `<td>${v}<br><span class="muted">${pct(v, t.n)}</span></td>`;
  const head = l => `<tr class="part"><td colspan="3">${l}</td></tr>`;
  return `<details open><summary style="font-weight:700;margin:14px 0 6px;cursor:pointer">${name} <span class="muted" style="font-weight:400">(${t.n} ${t.n === 1 ? "player" : "players"})</span></summary>
${t.n ? `<div class="wrap"><table class="steps"><tr><th>Step</th><th>Got here</th><th>Left here</th></tr>
${t.steps.map(x => (!x.key ? head(x.label) : `<tr><td>${x.opt ? `<i>${x.label}</i>` : x.label}</td>${of(x.n)}${x.opt || x.key === "g3-solved" ? "<td></td>" : x.left ? of(x.left).replace("<td>", x.left === most ? `<td class="most">` : "<td>") : `<td class="muted">0</td>`}</tr>`)).join("")}
${head(skip)}${t.skips.map(x => `<tr><td>${x.label}</td>${of(x.n)}<td></td></tr>`).join("")}
</table></div>` : `<p class="muted">Nobody yet since these steps are recorded.</p>`}</details>`;
}).join("")}
<h2>First-day funnel by source</h2>
<p class="muted">New players on their first day, by the ad link of their first visit (none: shares, search, direct). Each step: how many got that far, and the share of everyone who opened it (the welcome card, first tap and first guess are recorded from Dec 27: a share of the players since). Days that are over only. Updated every 30 minutes.</p>
${(() => {
  const name = x => (x.source === "*" ? "<b>All sources</b>" : x.source ? esc(x.source) : "No ad");
  const cell = (n, of, note = pct(n, of)) => `${n}<br><span class="muted" style="white-space:nowrap">${note}</span>`;
  const steps = [["Opened the game", "opened"], ["Went on from the start screen", "play"], ...FIRST_ROWS];
  const table = (rows, keys) => `<div class="wrap"><table><tr><th>Step</th>${rows.map(x => `<th>${name(x)}</th>`).join("")}</tr>${steps.filter(([, k]) => keys.includes(k)).map(([l, k, c]) => `<tr${c ? ` class="${c}"` : ""}><td>${l}</td>${rows.map(x => `<td>${cell(x[k], ...firstOf(x, k, x.opened))}</td>`).join("")}</tr>`).join("")}</table></div>`;
  return `<h3 style="font-size:14px;margin:14px 0 6px">Every step: new players since ${esc(short(FN.from))}</h3>
${FN.recent[0].opened ? table(FN.recent, steps.map(([, k]) => k).filter(k => k !== "play")) : `<p class="muted">The tutorial and grid steps are saved from ${esc(short(FN.from))}: the first full day shows here tomorrow.</p>`}
<h3 style="font-size:14px;margin:14px 0 6px">All time (since ${esc(short(FN.first))}): the steps saved from the start</h3>
${table(FN.allTime, ["opened", "play", "finished"])}`;
})()}
<h2>Retention</h2>
<p class="muted">The last 30 days (New York days), ${esc(short(RT.from))} to ${esc(short(RT.to))}. A day counts once the day after it is over. Back: opened the game or finished. Updated every 30 minutes.</p>
<div class="wrap"><table><tr><th></th><th>Players</th><th>Back</th></tr>
${[["New players who finished their first game: back the next day", RT.d1Finishers],
  ["New players who didn't finish: back the next day", RT.d1NonFinishers, "dim"],
  ["Said they enjoyed it (survey): back the next day", RT.d1Enjoyed],
  ["Said they didn't enjoy it: back the next day", RT.d1NotEnjoyed, "dim"],
  ["New players back at least once in their first 7 days", RT.week],
  ["All new players: back the next day (D1)", RT.d1All, "sum"],
  ["All new players: back on day 7 (D7)", RT.d7All, "sum"]].map(([l, r, c]) => `<tr${c ? ` class="${c}"` : ""}><td>${l}</td><td>${r.n}</td><td>${r.yes} (${pct(r.yes, r.n)})</td></tr>`).join("")}
</table></div>
<h2>D1 and D7 by where players came from</h2>
<div class="wrap"><table><tr><th>Source</th><th>New</th><th>D1</th><th>D7</th></tr>
${RT.sources.length ? RT.sources.map(x => `<tr><td>${x.source ? esc(x.source) : "No ad (shares, search, direct)"}</td><td>${x.n1}</td><td>${pct(x.d1, x.n1)}</td><td>${x.n7 ? `${pct(x.d7, x.n7)} <span class="muted">of ${x.n7}</span>` : "–"}</td></tr>`).join("") : `<tr><td class="muted" colspan="4">No new players yet.</td></tr>`}
</table></div>
<p class="muted">Source: the ad link (utm_content) of their first visit. D1: back the next day. D7: back on day 7 (only players whose day 7 is over).</p>
<h2>Regular players (finished at least once in 30 days)</h2>
<div class="tiles">
  <div class="tile"><b>${RT.days.players}</b><span>players</span></div>
  <div class="tile"><b>${pct(RT.reminders.yes, RT.reminders.n)}</b><span>have a reminder on (${RT.reminders.yes})</span></div>
  <div class="tile"><b>${RT.days.avg.toFixed(1)}</b><span>days played, average</span></div>
  <div class="tile"><b>${RT.days.median}</b><span>days played, median</span></div>
</div>
<div class="wrap"><table><tr><th>Days played (of 30)</th><th>Players</th><th></th></tr>
${RT.days.buckets.map(b => `<tr><td>${b.lo === b.hi ? b.lo : `${b.lo}-${b.hi}`}</td><td>${b.n}</td><td>${pct(b.n, RT.days.players)}</td></tr>`).join("")}
</table></div>
<p class="muted">Days played: days they finished the Daily. Reminder: phone notifications or email turned on now.</p>
<h2>Ads (last 7 days)</h2>
<div class="wrap"><table><tr><th>Ad</th><th>Visitors</th><th>Pressed Play</th><th>Finished</th></tr>
${ad.length ? ad.map(a => adRow(esc(a.ad), a)).join("") + adRow("All ads", adAll, "sum") : `<tr><td class="muted" colspan="4">No ad visitors this week.</td></tr>`}
${noAd ? adRow("Not from an ad", noAd, "dim") : ""}
</table></div>
<p class="muted">An ad is the utm_content name in its link. Each visitor counts once a day.</p>
<h2>Survey</h2>
<div class="wrap"><table><tr><th></th><th>Answers</th><th>Enjoyed it</th><th>Back: yes / maybe / no</th></tr>
${sv(K.survey.new, "New players")}${sv(K.survey.regular, "Regulars")}</table></div>
<p class="muted">All time. The written answers are on the Survey tab.</p>
`;
  const html = `${head}${evaluation ? evalBody() : keyBody()}
</body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

// ---- The weekly report: every Monday morning, last week's numbers by email --
// Sent from stats@playunstruck.com through Cloudflare Email Routing (the
// SEND_EMAIL binding in wrangler.jsonc) to the address in the REPORT_EMAIL
// variable (Workers & Pages > play > Settings > Variables and Secrets). It
// has to be a verified destination address in Email Routing. Kept out of the
// code on purpose. The admin page has a button that sends one right away.
const REPORT_FROM = "stats@playunstruck.com";
async function weeklyReport(env) {
  const to = (env.REPORT_EMAIL || "").trim();
  if (!to || !env.SEND_EMAIL) return { error: "REPORT_EMAIL isn't set (or the email binding is missing)." };
  const stub = env.LEADERBOARD.get(env.LEADERBOARD.idFromName("global"));
  const K = await stub.keyStats(-1); // (the 7 days to yesterday: sent Monday morning, that's Monday to Sunday)
  const esc = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "–");
  const short = d => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  const sum = k => K.perDay.reduce((a, d) => a + (d[k] || 0), 0);
  const back = K.perDay.filter(d => d.backNextDay != null);
  const row = (label, value) => `<tr><td style="padding:4px 12px 4px 0;color:#555">${label}</td><td style="padding:4px 0;font-weight:700">${value}</td></tr>`;
  const ads = K.ads.filter(a => a.ad).map(a => `<tr><td style="padding:3px 10px 3px 0">${esc(a.ad)}</td><td align="right" style="padding:3px 10px">${a.visitors}</td><td align="right" style="padding:3px 10px">${pct(a.played, a.visitors)}</td><td align="right" style="padding:3px 0 3px 10px">${pct(a.finished, a.visitors)}</td></tr>`).join("");
  const subject = `Unstruck week to ${short(K.to)}: ${K.weekPlayers} players, ${sum("newPlayers")} new`;
  const html = `<!doctype html><html><body style="margin:0;padding:20px;font:15px/1.45 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#222;background:#f6f3ee">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:20px 22px">
<h1 style="font-size:20px;margin:0 0 2px">Unstruck: last week</h1>
<div style="color:#777;font-size:13px;margin-bottom:14px">${short(K.from)} to ${short(K.to)} (New York days).</div>
<table style="border-collapse:collapse">
${row("Players ever", K.everyone)}
${row("Players this week", K.weekPlayers)}
${row("New players", sum("newPlayers"))}
${row("Finished on 2+ days", K.multiDay)}
${row("New players back the next day", pct(back.reduce((a, d) => a + d.backNextDay, 0), back.reduce((a, d) => a + d.newPlayers, 0)))}
${row("Reminders on (phone + email)", `${K.pushOn} + ${K.emailOn}`)}
</table>
${ads ? `<h2 style="font-size:16px;margin:18px 0 6px">Ads</h2><table style="border-collapse:collapse;font-size:14px"><tr style="color:#777"><td style="padding:3px 10px 3px 0">Ad</td><td align="right" style="padding:3px 10px">Visitors</td><td align="right" style="padding:3px 10px">Played</td><td align="right" style="padding:3px 0 3px 10px">Finished</td></tr>${ads}</table>` : ""}
<p style="margin:18px 0 0"><a href="https://playunstruck.com/admin?view=key" style="color:#2f6fcf">Open the key stats</a></p>
</div></body></html>`;
  // A plain MIME message (HTML, base64 so any character is safe).
  const bytes = new TextEncoder().encode(html);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  const body = btoa(bin).replace(/.{76}/g, "$&\r\n");
  const raw = [
    `From: Unstruck stats <${REPORT_FROM}>`, `To: ${to}`, `Subject: ${subject.replace(/[^\x20-\x7e]/g, "")}`,
    `Date: ${new Date().toUTCString()}`, `Message-ID: <${crypto.randomUUID()}@playunstruck.com>`,
    "MIME-Version: 1.0", "Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: base64", "", body
  ].join("\r\n");
  await env.SEND_EMAIL.send(new EmailMessage(REPORT_FROM, to, raw));
  return { ok: true, subject };
}
