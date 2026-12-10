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

// The leaderboard's Durable Object class has to be exported from here.
export { Leaderboard };

export default {
  // Every Monday (see "triggers" in wrangler.jsonc): last week's report by email.
  // Every hour: the daily reminder emails (each player at 9 AM their time).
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
// The admin tabs: "" (scores), "key" and "stats"; anything else is the scores.
const adminView = v => (v === "key" || v === "stats" || v === "survey" || v === "notify" || v === "bugs" ? v : "");
const adminHref = v => (adminView(v) ? `/admin?view=${adminView(v)}` : "/admin");
function adminTabs(on, loggedIn) {
  const tab = (v, label) => `<a href="${adminHref(v)}" style="text-decoration:none;padding:6px 12px;border-radius:999px;${v === on ? "background:#f1ece2;color:#1b1a18" : "color:#f1ece2;border:1px solid #34312d"}">${label}</a>`;
  return `<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 14px">${tab("key", "Key stats")}${tab("", "Scores")}${tab("stats", "All stats")}${tab("survey", "Survey")}${tab("notify", "Notifications")}${tab("bugs", "Bugs")}${adminLoginBar(loggedIn, on)}</div>`;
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
    if (form.get("action") === "report") {
      let res;
      try { res = await weeklyReport(env); } catch (e) { res = { error: e && e.message || "Sending failed." }; }
      return page(200, "Weekly report", res.ok ? `<p>Sent: <b>${String(res.subject).replace(/</g, "&lt;")}</b>. Check your inbox (and spam, the first time).</p><p><a href="/admin?view=stats">Back</a></p>` : `<p>Not sent: ${String(res.error).replace(/</g, "&lt;")}</p><p><a href="/admin?view=stats">Back</a></p>`);
    }
    if (form.get("game") === "speed") await stub.adminRemoveSpeed(String(form.get("day")), String(form.get("device")));
    else await stub.adminRemove(String(form.get("day")), String(form.get("device")));
    return Response.redirect(`${url.origin}/admin`, 303);
  }
  if (url.searchParams.get("view") === "login") return adminLogin(200, "", url.searchParams.get("back"));
  if (url.searchParams.get("view") === "stats") return adminStats(url, stub, env, loggedIn);
  if (url.searchParams.get("view") === "key") return adminKey(url, stub, env, loggedIn);
  if (url.searchParams.get("view") === "survey") return adminSurvey(stub, loggedIn);
  if (url.searchParams.get("view") === "notify") return adminNotify(stub, loggedIn);
  if (url.searchParams.get("view") === "bugs") return adminBugs(stub, loggedIn);
  const days = [easternDate(), easternDate(-1), easternDate(-2)];
  const data = await stub.adminList(days);
  const weeks = [easternWeek(), easternWeek(-1)];
  const speed = await stub.adminSpeed(weeks);
  const esc = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const time = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
  // Old rows kept the raw address; tag those the same way as new ones.
  const net = async ip => (await netTag(ip)).slice(0, 6);
  // Which browsers and networks show up on more than one score (any day).
  const all = [...Object.values(data).flat(), ...Object.values(speed).flat()];
  const nets = {};
  for (const r of all) { r.net = await net(r.ip); nets[r.net] = (nets[r.net] || 0) + 1; }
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
  // Speed: this week and last; most grids, then fewest guesses.
  html += `<h1 style="margin-top:30px">Speed: this week and last</h1>`;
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
<p class="key">Red rows: under 5 seconds per guess. A yellow network tag: that network sent more than one score in these 3 days (one person on several browsers, or a shared home or office network). Browser is the same 6 letters every day for the same browser. Not ranked: a new browser on a network that sent a score in the 30 minutes before (kept off the public board automatically). For Speed, red means under 6 seconds per solved grid.</p>
<div class="wrap">${html}</div></body></html>`;
  return new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

// Logged in or not, at the end of the admin tabs.
// ---- /admin?view=survey: the in-game survey (players' own words: log in first) ----
const SURVEY_RATINGS = [["fun", "Enjoyed it"], ["hard", "How hard (1 too easy, 5 too hard)"], ["again", "Will come back"], ["clear", "Easy to understand"], ["g1", "Grid 1"], ["g2", "Grid 2"], ["g3", "Grid 3"]];
const SURVEY_TEXTS = [["whyno", "Main reason not coming back"], ["reasons", "Why come back, or not"], ["wish", "Wishes"], ["whynot", "Why not fun"], ["back", "What would bring them back"], ["liked", "Liked"], ["disliked", "Didn't like"], ["missing", "Missing"], ["keeps", "What keeps them coming"]];
// The daily notification: how many have it on, and what the offer does.
async function adminNotify(stub, loggedIn) {
  const [ev, rem] = await Promise.all([stub.adminAbCounts(), stub.remindStats().catch(() => ({}))]);
  const p = k => ev[k]?.people || 0, d = k => ev[k]?.days || 0;
  const pct = (a, b) => (b ? ` (${Math.round((100 * a) / b)}%)` : "");
  const row = (label, v, note = "") => `<tr><td>${label}${note ? `<div class="muted" style="font-size:12px">${note}</div>` : ""}</td><td><b>${v}</b></td></tr>`;
  const popB = p("pushpop-shown-button"), popS = p("pushpop-shown-steps");
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Unstruck notifications</title>
<style>body{margin:0;padding:16px;background:#1b1a18;color:#f1ece2;font:14px/1.45 -apple-system,Segoe UI,Roboto,Arial,sans-serif}h1{font-size:20px}h2{font-size:16px;margin:22px 0 8px}.muted{opacity:.6}
table{border-collapse:collapse;width:100%;max-width:640px;font-size:14px}td,th{padding:8px 6px;border-bottom:1px solid #34312d;text-align:left;vertical-align:top}th{opacity:.6;font-weight:600}</style></head><body>${adminTabs("notify", loggedIn)}
<h1>Daily notification</h1>
<p class="muted" style="max-width:640px">Counts are people (browsers) unless they say days.</p>
<table>
${row("Notifications on now", rem.push || 0, "phones that get the daily notification")}
${row("New sign-ups", `${rem.pushToday || 0} in the last day, ${rem.pushWeek || 0} in the last 7 days`)}
${row("Notifications sent", rem.pushSent || 0)}
${row("Turned them on", p("push-on"), "anywhere: the pop-up, the card on the results or Settings")}
${row("Phone said no", p("push-denied"), "tapped Turn on, then didn't allow them")}
${row("Turned them off", p("push-off"))}
${row("Opened the game from one", `${d("via-push-open")} days`)}
${row("Played after opening", `${d("via-push-play")} days`)}
</table>
<h2>Sign-ups by day</h2>
<table><tr><th>Day (New York)</th><th>Sign-ups</th></tr>${(rem.pushDays || []).map(r => `<tr><td>${r.day}</td><td><b>${r.n}</b></td></tr>`).join("") || `<tr><td colspan="2" class="muted">None yet</td></tr>`}</table>
<p class="muted" style="max-width:640px;font-size:12px">Phones that still have them on (one that turns them off drops out).</p>
<h2>The pop-up (returning players)</h2>
<table>
${row("Shown with a Turn on button", popB, "Android, and iPhones from the Home Screen icon")}
${row("Turned on from it", `${p("pushpop-on")}${pct(p("pushpop-on"), popB)}`)}
${row("Shown with the iPhone steps", popS, "iPhone in Safari")}
${row("Tapped Got it", `${p("pushpop-gotit")}${pct(p("pushpop-gotit"), popS)}`)}
${row("Tapped Hide", `${p("pushpop-hide")}${pct(p("pushpop-hide"), popB + popS)}`)}
</table>
<h2>The card on the results</h2>
<table>
${row("Shown", p("remind-shown"))}
${row("Not interested", p("remind-no"))}
</table>
<p class="muted" style="max-width:640px">Email reminders are no longer offered. Still getting them: <b>${rem.active || 0}</b> (sent ${rem.sent || 0} in all).</p>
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
  const rows = await stub.adminBugs();
  const open = rows.filter(r => !r.done).length;
  const when = at => new Date(at).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return html(`<p class="muted">${rows.length} reports, ${open} not marked fixed. Newest first. Times are New York.</p>` + (rows.map(r => `<div class="q${r.done ? " done" : ""}">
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
  const groups = { new: rows.filter(r => r.kind === "new"), regular: rows.filter(r => r.kind === "regular"), survival: rows.filter(r => r.kind === "survival") };
  const avg = (list, k) => { const v = list.map(r => r.data[k]).filter(x => typeof x === "number" && x > 0); return v.length ? (v.reduce((a, b) => a + b, 0) / v.length).toFixed(1) + ` <span class="muted">(${v.length})</span>` : "–"; };
  const count = (list, k, v) => list.filter(r => r.data[k] === v).length;
  const wants = list => { const c = {}; list.forEach(r => (r.data.want || []).forEach(w => { c[w] = (c[w] || 0) + 1; })); return Object.entries(c).sort((a, b) => b[1] - a[1]).map(([w, n]) => `${esc(w)} <b>${n}</b>`).join(" · ") || "–"; };
  const C = await stub.adminSurveyCounts();
  const c = (k, f) => C[k]?.[f] || 0;
  // Who saw it, said no, said yes then left, or sent answers (browsers, all time).
  let html = `<h2>Who answered</h2><div class="wrap"><table><tr><th></th><th>Asked</th><th>Enjoyed it: yes / not really</th><th>One tap: yes / maybe / no</th><th>Said no</th><th>Said yes</th><th>Left it (Not now)</th><th>Sent answers</th></tr>` +
    [["new", "New players"], ["regular", "Regulars"], ["survival", "Survival"]].map(([k, l]) => `<tr><td>${l}</td><td>${c(k, "shown")}</td><td>${k === "survival" ? "–" : `${c(k, "enjoyyes")} / ${c(k, "enjoyno")}`}</td><td>${c(k, "tapyes")} / ${c(k, "tapmaybe")} / ${c(k, "tapno")}</td><td>${c(k, "decline")}</td><td>${c(k, "accept")}</td><td>${c(k, "skip")}</td><td>${c(k, "sent")}</td></tr>`).join("") +
    `</table></div><p class="muted">Counts browsers. "Asked" started counting with the survey; "Said no / yes" from the yes/no question onward. Empty sends count as "Not now". From Dec 10 the question is one tap: new players "Will you play again tomorrow?", regulars "Will you keep playing?" (yes = every day, maybe = sometimes), Survival "Did you enjoy it?". Then "Tell us more" (Said yes) opens the full questions.</p>`;
  html += `<h2>Answers</h2><div class="wrap"><table><tr><th></th><th>New players (day 1)</th><th>Regulars</th></tr><tr><td>Answers</td><td>${groups.new.length}</td><td>${groups.regular.length}</td></tr>`;
  for (const [k, l] of SURVEY_RATINGS) html += `<tr><td>${l}</td><td>${avg(groups.new, k)}</td><td>${avg(groups.regular, k)}</td></tr>`;
  const times = list => ["1-3", "4-10", "10+"].map(v => `${v}: <b>${count(list, "times", v)}</b>`).join(" · ");
  html += `<tr><td>Says they've played</td><td>–</td><td>${times(groups.regular)}</td></tr>`;
  html += `<tr><td>Picked (what would bring them back / make it better)</td><td>${wants(groups.new)}</td><td>${wants(groups.regular)}</td></tr></table></div>`;
  html += `<p class="muted">Ratings are 1–5. New players are asked after their first day; regulars after their 4th day.</p>`;
  html += `<h2>Survival</h2><p>Enjoyed it: <b>${avg(groups.survival, "fun")}</b> · ${groups.survival.length} answers (asked once, after a player's first run)</p>` +
    (groups.survival.filter(r => r.data.wish).map(r => `<div class="q"><div class="muted">${esc(r.day)} · ${r.played} days played<span class="tag">${esc(r.device)}</span></div>${esc(r.data.wish)}</div>`).join("") || "");
  // Every answer, with how much that player has played (now, not just when they answered).
  const since = d => d ? Math.round((Date.parse(r0day) - Date.parse(d)) / 86400000) + 1 : "–";
  const r0day = new Date().toISOString().slice(0, 10);
  const n = v => (typeof v === "number" ? v : "–");
  html += `<h2>Each answer</h2><div class="wrap"><table><tr><th>Answered</th><th>Who</th><th>Days played</th><th>Days since first seen</th><th>Enjoyed?</th><th>Back tomorrow?</th><th>Says played</th><th>Enjoy</th><th>Hard</th><th>Come back</th><th>Picked</th><th>Wish / why not</th></tr>` +
    rows.filter(r => Object.keys(r.data).some(k => !["days", "first", "enjoyed", "next"].includes(k))).map(r => `<tr><td>${esc(r.day)}</td><td>${r.kind === "new" ? "New" : r.kind === "survival" ? "Survival" : "Regular"}<span class="tag">${esc(r.device)}</span></td><td>${r.played ?? r.data.days ?? "–"}${r.played != null && r.data.days != null && r.played !== r.data.days ? ` <span class="muted">(${r.data.days} then)</span>` : ""}</td><td>${since(r.data.first)}</td><td>${r.data.enjoyed === "yes" ? "Yes" : r.data.enjoyed === "no" ? "<b>Not really</b>" : "–"}</td><td>${{ yes: "Yes", maybe: "Maybe", no: "<b>No</b>" }[r.data.next] || "–"}</td><td>${esc(r.data.times || "–")}</td><td>${n(r.data.fun)}</td><td>${n(r.data.hard)}</td><td>${n(r.data.again)}</td><td>${esc((r.data.want || []).join(", ")) || "–"}</td><td>${esc(r.data.wish || "")}${r.data.whynot ? `${r.data.wish ? "<br>" : ""}<span class="muted">Why not:</span> ${esc(r.data.whynot)}` : ""}</td></tr>`).join("") + `</table></div>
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

// ---- GoatCounter's key numbers, for the stats page ---------------------------
// Read with a GoatCounter API key that has "Read statistics" (GoatCounter:
// Settings > API), saved on Cloudflare as a Secret named GOATCOUNTER_TOKEN.
// Without it the stats page says how to set it up. Days are New York days.
async function goatStats(env, from, to) {
  const token = (env.GOATCOUNTER_TOKEN || "").trim();
  if (!token) return { missing: true };
  const site = (env.GOATCOUNTER_SITE || "unstruck").trim().replace(/[^a-z0-9-]/gi, "");
  const hourFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" });
  const nyMidnight = day => { const t = new Date(`${day}T05:00:00Z`); return new Date(t.getTime() - (+hourFmt.format(t) % 24) * 3600e3); };
  const next = day => { const t = new Date(`${day}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10); };
  const stamp = t => t.toISOString().slice(0, 19) + "Z";
  const q = `start=${stamp(nyMidnight(from))}&end=${stamp(new Date(nyMidnight(next(to)).getTime() - 3600e3))}`;
  const get = async path => {
    const res = await fetch(`https://${site}.goatcounter.com/api/v0/${path}`, { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
    if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? "GoatCounter refused the API key (it needs the \"Read statistics\" permission)." : `GoatCounter answered ${res.status}.`);
    return res.json();
  };
  try {
    const [hits, refs] = await Promise.all([get(`stats/hits?${q}&limit=100`), get(`stats/toprefs?${q}&limit=8`).catch(() => ({ stats: [] }))]);
    return {
      hits: (hits.hits || []).map(h => ({ path: String(h.path || "").replace(/^\//, ""), event: !!h.event, count: +h.count || 0 })),
      refs: (refs.stats || []).map(r => ({ name: String(r.name || ""), count: +r.count || 0 }))
    };
  } catch (e) {
    return { error: (e && e.message) || "Couldn't reach GoatCounter." };
  }
}

// The stats pages' look (All stats and Key stats).
const STATS_CSS = `:root{--bg:#1b1a18;--panel:#24221f;--line:#34312d;--text:#f1ece2;--muted:#a39d92;--new:#5b8fd6;--ret:#4f9b5c;--grid:#34312d}
*{box-sizing:border-box}body{margin:0;padding:16px;background:var(--bg);color:var(--text);font:14px/1.4 -apple-system,Segoe UI,Roboto,Arial,sans-serif;max-width:1000px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:26px 0 8px}.muted{color:var(--muted);font-size:13px}
.tabs{display:flex;gap:8px;margin:0 0 14px}.tabs a{color:var(--text);text-decoration:none;padding:6px 12px;border-radius:999px;background:var(--panel);border:1px solid var(--line)}.tabs a.on{background:var(--text);color:var(--bg)}
form{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0 4px}input[type=date]{background:var(--panel);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:6px 8px;font:inherit;color-scheme:dark}
button{background:var(--text);color:var(--bg);border:0;border-radius:8px;padding:7px 14px;font:inherit;font-weight:700}
.chip{color:var(--text);text-decoration:none;font-size:13px;padding:5px 10px;border-radius:999px;border:1px solid var(--line)}.chip.on{background:var(--panel);border-color:var(--muted)}
.tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
.tile{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:10px 12px}.tile b{display:block;font-size:24px;font-variant-numeric:tabular-nums}.tile span{color:var(--muted);font-size:12px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:12px;position:relative}
.ctl{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:8px}.ctl select{background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:5px 8px;font:inherit}
.seg{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden}.seg button{background:transparent;color:var(--muted);border-radius:0;padding:5px 10px;font-weight:600}.seg button.on{background:var(--line);color:var(--text)}
svg{display:block;width:100%;height:auto}svg text{fill:var(--muted);font-size:11px;font-variant-numeric:tabular-nums}
.legend{display:flex;gap:14px;font-size:13px;margin:4px 0 6px}.legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px;vertical-align:-1px}
.tip{position:absolute;pointer-events:none;background:#0f0e0d;border:1px solid var(--line);border-radius:8px;padding:6px 9px;font-size:12px;white-space:nowrap;display:none;z-index:2}
table{border-collapse:collapse;width:100%;font-size:13px}td,th{padding:5px 6px;border-bottom:1px solid var(--line);text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}th:first-child,td:first-child{text-align:left}th{color:var(--muted);font-weight:600}
.wrap{overflow-x:auto}
.days{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px}.days button{background:transparent;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:4px 10px;font-weight:600;font-size:12px}.days button i{display:inline-block;width:9px;height:9px;border-radius:3px;margin-right:5px;vertical-align:-1px;opacity:.35}.days button.on{color:var(--text);border-color:var(--muted)}.days button.on i{opacity:1}.days button:disabled{opacity:.35}
`;

// Guesses needed per grid (finished players in the range), and how many would
// go over a cap of 3 / 4 / 5 guesses on grids 1 / 2 / 3.
const GRID_CAPS = [5, 5, 9];
function gridDistTable(d) {
  if (!d || !d.players) return `<p class="muted">No finished games in this range.</p>`;
  const cols = [1, 2, 3, 4, 5, 6];
  const pct = (n, of) => (of ? Math.round(n / of * 100) : 0);
  const rows = d.grids.map((g, i) => {
    const cells = cols.map(c => { const n = g.filter(x => (c === 6 ? x >= 6 : x === c)).length; return `<td>${pct(n, g.length)}% <span class="muted">(${n})</span></td>`; }).join("");
    const over = g.filter(x => x > GRID_CAPS[i]).length;
    const avg = g.reduce((a, b) => a + b, 0) / g.length;
    return `<tr><td>Grid ${i + 1}</td>${cells}<td>${avg.toFixed(1)}</td><td><b>${pct(over, g.length)}%</b> <span class="muted">(${over})</span></td></tr>`;
  }).join("");
  const anyOver = d.rows.filter(g => g.some((x, i) => x > GRID_CAPS[i])).length;
  return `<table><tr><th></th>${cols.map(c => `<th>${c === 6 ? "6+" : c}</th>`).join("")}<th>Avg</th><th>Over cap</th></tr>${rows}</table>
<p class="muted" style="margin:6px 0 0">${d.players} finished games. Caps tested: ${GRID_CAPS.join(" / ")} guesses on grids 1 / 2 / 3. <b>${pct(anyOver, d.players)}%</b> (${anyOver}) would have gone over the cap on at least one grid. Only finished games count, so people who quit aren't in here.</p>`;
}

// ---- /admin?view=stats: the player base over a range of days -------------
async function adminStats(url, stub, env = {}, loggedIn = false) {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const to = iso.test(url.searchParams.get("to") || "") ? url.searchParams.get("to") : easternDate();
  let from = iso.test(url.searchParams.get("from") || "") ? url.searchParams.get("from") : easternDate(-6);
  if (from > to) from = to;
  const data = await stub.adminStats(from, to);
  const esc = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  const quick = n => { const f = easternDate(-(n - 1)); return `<a class="chip${from === f && to === easternDate() ? " on" : ""}" href="/admin?view=stats&from=${f}&to=${easternDate()}">${n} days</a>`; };
  const body = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Unstruck stats</title>
<style>
${STATS_CSS}</style></head><body>
${adminTabs("stats", loggedIn)}
<h1>Unstruck players</h1>
<form method="get" action="/admin"><input type="hidden" name="view" value="stats">
  <label class="muted">From <input type="date" name="from" value="${esc(from)}"></label>
  <label class="muted">To <input type="date" name="to" value="${esc(to)}"></label><button>Show</button>
  ${quick(7)}${quick(14)}${quick(30)}${quick(90)}</form>
${loggedIn ? `<form method="post" action="/admin" style="margin:6px 0 10px"><input type="hidden" name="action" value="report"><input type="hidden" name="back" value="stats"><button type="submit">Email me last week's report now</button> <span class="muted">(it also comes by itself every Monday morning)</span></form>` : `<p class="muted">The weekly report comes by email every Monday morning.</p>`}
<p class="muted">Days are New York days. Visits and Play presses are counted from ${esc(data.visitsStart || "today")} on (earlier days show only finishes). A "player" is one browser.</p>
<div class="tiles" id="tiles"></div>
<p class="muted">Visitors, play rate, ads and GoatCounter: see <a href="/admin?view=key" style="color:inherit">Key stats</a>.</p>
<h2>When people finish (New York time, 15-minute steps)</h2>
<div class="card"><div class="ctl"><select id="histDay"></select><span class="seg" id="histMode"><button class="on" data-m="n">Number</button><button data-m="p">Percent</button></span></div>
<div id="hist"></div><div class="tip" id="tip1"></div></div>
<h2>Compare days (4-hour blocks, New York time)</h2>
<div class="card"><div class="ctl"><span class="seg" id="cmpMode"><button class="on" data-m="n">Number</button><button data-m="p">Percent of the day</button></span></div>
<div class="days" id="cmpDays"></div><div id="cmp"></div><div class="tip" id="tip3"></div>
<p class="muted" style="margin:6px 0 0">Pick up to 7 days. Each weekday keeps its own color, so two of the same weekday can't be picked together. Percent: the share of that day's finishes in each block.</p></div>
<h2>Finishes per day</h2>
<div class="card"><div class="legend"><span><i style="background:var(--ret)"></i>Returning players</span><span><i style="background:var(--new)"></i>First-day players</span></div>
<div id="daily"></div><div class="tip" id="tip2"></div></div>
<h2>Do new players come back?</h2>
<div class="card wrap"><table id="ret"></table><p class="muted" style="margin:6px 0 0">Players grouped by the day they were first seen. "Came back": opened the game or finished it on a later day. "Finished day 1": those who finished all 3 grids on their first day, and how many of them came back. A gray number is still counting (that window isn't over yet).</p></div>
<h2>Guesses per grid</h2>
<div class="card wrap">${gridDistTable(data.gridDist)}</div>
<h2>Each day</h2>
<div class="card wrap"><table id="tbl"></table></div>
<h2>Other events</h2>
<div class="card wrap"><table id="ev"></table><p class="muted" style="margin:6px 0 0">The smaller moments (the key ones are on Key stats). Players: different browsers. Days: player-days (a browser counts once a day per event). Counted from ${esc(data.eventsStart || "today")} on.</p></div>
<script>
const D = ${json};
const $ = id => document.getElementById(id);
const fmtT = ms => ms == null ? "–" : Math.floor(ms / 60000) + ":" + String(Math.floor(ms / 1000) % 60).padStart(2, "0");
const n1 = v => v == null ? "–" : v.toFixed(1);
const short = d => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const wk = d => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
const days = D.days, withData = days.filter(d => d.finished > 0);
const maxDay = days.reduce((a, d) => d.finished > (a?.finished ?? -1) ? d : a, null), minDay = days.reduce((a, d) => d.finished < (a?.finished ?? Infinity) ? d : a, null);
const tile = (v, l) => '<div class="tile"><b>' + v + '</b><span>' + l + '</span></div>';
$("tiles").innerHTML = [
  tile(D.finishes, "finishes in range"), tile(D.uniqueFinishers, "players who finished"), tile(D.newInRange, "new players in range"),
  tile(D.returning, "returning (first seen earlier)"), tile(D.multiDay, "finished on 2+ days"),
  tile(maxDay ? maxDay.finished : "–", "busiest day" + (maxDay ? " · " + short(maxDay.day) : "")), tile(minDay ? minDay.finished : "–", "quietest day" + (minDay ? " · " + short(minDay.day) : "")),
  tile(n1(D.finishes / days.length), "finishes per day (avg)"), tile(n1(D.avgGuesses), "avg score (guesses)"), tile(fmtT(D.medianTime), "median time"),
  tile(D.allPeople, "players ever seen"), tile(D.allFinishers, "players ever finished"), tile(D.speedRuns, "Speed runs")
].join("");
// ---- a small bar chart in SVG, with a hover tooltip -----------------------
function bars(el, tip, series, labels, ticks, tipText, opts = {}) {
  const W = 960, H = 240, L = 34, R = 8, T = 10, B = 24, n = labels.length;
  const totals = labels.map((_, i) => series.reduce((a, s) => a + s.values[i], 0));
  let max = Math.max(1, ...totals); const step = max <= 5 ? 1 : max <= 10 ? 2 : Math.ceil(max / 5 / 5) * 5; max = Math.ceil(max / step) * step;
  const bw = (W - L - R) / n, y = v => T + (H - T - B) * (1 - v / max);
  let g = "";
  for (let v = 0; v <= max; v += step) g += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="var(--grid)" stroke-width="1"/><text x="' + (L - 6) + '" y="' + (y(v) + 4) + '" text-anchor="end">' + (opts.pct ? v + "%" : v) + '</text>';
  let m = "";
  labels.forEach((_, i) => {
    let base = 0; const x = L + i * bw + Math.min(2, bw * .15), w = Math.max(1, bw - Math.min(4, bw * .3));
    series.forEach((s, k) => { const v = s.values[i]; if (!v) return; const top = y(base + v), h = y(base) - top - (k ? 1 : 0); m += '<rect x="' + x + '" y="' + top + '" width="' + w + '" height="' + Math.max(1, h) + '" rx="' + Math.min(4, w / 2) + '" fill="' + s.color + '"/>'; base += v; });
    m += '<rect class="hit" data-i="' + i + '" x="' + (L + i * bw) + '" y="' + T + '" width="' + bw + '" height="' + (H - T - B) + '" fill="transparent"/>';
  });
  const tk = ticks.map(([i, t]) => '<text x="' + (L + i * bw + (opts.edge ? 0 : bw / 2)) + '" y="' + (H - 6) + '" text-anchor="' + (opts.edge && i >= n ? "end" : opts.edge && i === 0 ? "start" : "middle") + '">' + t + '</text>').join("");
  el.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + (opts.label || "") + '">' + g + m + tk + '</svg>';
  el.querySelectorAll(".hit").forEach(r => {
    r.addEventListener("mousemove", e => { const box = el.parentElement.getBoundingClientRect(); tip.innerHTML = tipText(+r.dataset.i); tip.style.display = "block"; tip.style.left = Math.min(box.width - tip.offsetWidth - 8, e.clientX - box.left + 12) + "px"; tip.style.top = (e.clientY - box.top - 10) + "px"; r.setAttribute("fill", "rgba(255,255,255,.06)"); });
    r.addEventListener("mouseleave", () => { tip.style.display = "none"; r.setAttribute("fill", "transparent"); });
  });
}
// ---- when people finish ---------------------------------------------------
const clock = b => { const m = b * 15, h = Math.floor(m / 60) % 24, mm = String(m % 60).padStart(2, "0"); return (h % 12 || 12) + ":" + mm + (h < 12 ? " AM" : " PM"); };
$("histDay").innerHTML = '<option value="all">All ' + days.length + ' days together</option>' + days.slice().reverse().map(d => '<option value="' + d.day + '">' + wk(d.day) + " " + short(d.day) + " (" + d.finished + ")</option>").join("");
let mode = "n";
function drawHist() {
  const pick = $("histDay").value, src = pick === "all" ? days : days.filter(d => d.day === pick);
  const counts = new Array(96).fill(0); src.forEach(d => d.bins.forEach((v, i) => counts[i] += v));
  const total = counts.reduce((a, b) => a + b, 0) || 1;
  const vals = mode === "p" ? counts.map(c => Math.round(c / total * 1000) / 10) : counts;
  const ticks = []; for (let h = 0; h <= 24; h += 3) ticks.push([h * 4, h === 24 ? "12 AM" : (h % 12 || 12) + (h < 12 ? " AM" : " PM")]);
  bars($("hist"), $("tip1"), [{ values: vals, color: "var(--ret)" }], counts, ticks, i => "<b>" + clock(i) + "–" + clock(i + 1) + "</b><br>" + counts[i] + " finished · " + (counts[i] / total * 100).toFixed(1) + "%", { pct: mode === "p", edge: true, label: "Finishes by time of day" });
}
$("histDay").onchange = drawHist;
$("histMode").onclick = e => { const b = e.target.closest("button"); if (!b) return; mode = b.dataset.m; $("histMode").querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b)); drawHist(); };
drawHist();
// ---- compare days in 4-hour blocks ----------------------------------------
// One color per weekday (Sun..Sat), so a day keeps its color whatever else is picked.
const WEEKDAY = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef"];
const dow = d => new Date(d + "T12:00:00Z").getUTCDay();
const blocks = ["12–4 AM", "4–8 AM", "8 AM–12", "12–4 PM", "4–8 PM", "8 PM–12"];
const blockCounts = d => [0, 1, 2, 3, 4, 5].map(b => d.bins.slice(b * 16, b * 16 + 16).reduce((a, v) => a + v, 0));
let picked = days.slice(-4).map(d => d.day), cmpMode = "n";
function drawCmp() {
  $("cmpDays").innerHTML = days.slice().reverse().map(d => {
    const on = picked.includes(d.day), clash = !on && (picked.length >= 7 || picked.some(p => dow(p) === dow(d.day)));
    return '<button data-day="' + d.day + '" class="' + (on ? "on" : "") + '"' + (clash ? " disabled" : "") + '><i style="background:' + WEEKDAY[dow(d.day)] + '"></i>' + wk(d.day) + " " + short(d.day) + "</button>";
  }).join("");
  const sel = days.filter(d => picked.includes(d.day));
  const el = $("cmp");
  if (!sel.length) { el.innerHTML = '<p class="muted">Pick a day above.</p>'; return; }
  const W = 960, H = 260, L = 38, R = 8, T = 10, B = 26;
  const vals = sel.map(d => { const c = blockCounts(d), t = c.reduce((a, b) => a + b, 0) || 1; return { d, c, v: cmpMode === "p" ? c.map(x => x / t * 100) : c }; });
  let max = Math.max(1, ...vals.flatMap(x => x.v)); const step = cmpMode === "p" ? (max > 50 ? 20 : 10) : max <= 5 ? 1 : max <= 10 ? 2 : Math.ceil(max / 5 / 5) * 5; max = Math.ceil(max / step) * step;
  const y = v => T + (H - T - B) * (1 - v / max), gw = (W - L - R) / 6, inner = gw * .8, bw = inner / sel.length;
  let g = "";
  for (let v = 0; v <= max; v += step) g += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="var(--grid)"/><text x="' + (L - 6) + '" y="' + (y(v) + 4) + '" text-anchor="end">' + v + (cmpMode === "p" ? "%" : "") + "</text>";
  let m = "";
  vals.forEach((x, k) => x.v.forEach((v, b) => {
    const bx = L + b * gw + (gw - inner) / 2 + k * bw, w = Math.max(1, bw - 2), top = y(v);
    if (v > 0) m += '<rect x="' + bx + '" y="' + top + '" width="' + w + '" height="' + Math.max(1, y(0) - top) + '" rx="' + Math.min(4, w / 2) + '" fill="' + WEEKDAY[dow(x.d.day)] + '"/>';
    m += '<rect class="hit" data-k="' + k + '" data-b="' + b + '" x="' + bx + '" y="' + T + '" width="' + bw + '" height="' + (H - T - B) + '" fill="transparent"/>';
  }));
  const tk = blocks.map((t, b) => '<text x="' + (L + b * gw + gw / 2) + '" y="' + (H - 7) + '" text-anchor="middle">' + t + "</text>").join("");
  el.innerHTML = '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Finishes by 4-hour block, compared across days">' + g + m + tk + "</svg>";
  el.querySelectorAll(".hit").forEach(r => {
    r.addEventListener("mousemove", e => { const x = vals[+r.dataset.k], b = +r.dataset.b, t = x.c.reduce((a, c) => a + c, 0) || 1, box = el.parentElement.getBoundingClientRect(), tip = $("tip3");
      tip.innerHTML = "<b>" + wk(x.d.day) + " " + short(x.d.day) + " · " + blocks[b] + "</b><br>" + x.c[b] + " finished · " + (x.c[b] / t * 100).toFixed(0) + "% of the day";
      tip.style.display = "block"; tip.style.left = Math.min(box.width - tip.offsetWidth - 8, e.clientX - box.left + 12) + "px"; tip.style.top = (e.clientY - box.top - 10) + "px"; r.setAttribute("fill", "rgba(255,255,255,.06)"); });
    r.addEventListener("mouseleave", () => { $("tip3").style.display = "none"; r.setAttribute("fill", "transparent"); });
  });
}
$("cmpDays").onclick = e => { const b = e.target.closest("button"); if (!b || b.disabled) return; const d = b.dataset.day; picked = picked.includes(d) ? picked.filter(x => x !== d) : [...picked, d]; drawCmp(); };
$("cmpMode").onclick = e => { const b = e.target.closest("button"); if (!b) return; cmpMode = b.dataset.m; $("cmpMode").querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b)); drawCmp(); };
drawCmp();
// ---- finishes per day -----------------------------------------------------
const every = Math.ceil(days.length / 10);
bars($("daily"), $("tip2"), [{ values: days.map(d => d.finished - d.newFinishers), color: "var(--ret)" }, { values: days.map(d => d.newFinishers), color: "var(--new)" }],
  days, days.map((d, i) => [i, i % every ? "" : short(d.day)]).filter(t => t[1]),
  i => "<b>" + wk(days[i].day) + " " + short(days[i].day) + "</b><br>" + days[i].finished + " finished<br>" + (days[i].finished - days[i].newFinishers) + " returning · " + days[i].newFinishers + " first day", { label: "Finishes per day" });
// ---- the table --------------------------------------------------------------
const pct = (a, b) => b ? Math.round(a / b * 100) + "%" : "–";
// ---- other events (off GoatCounter) ---------------------------------------
{
  const STEP = { "arrive-new": "arrived (new)", "arrive-unplayed": "arrived (hadn't played)", "arrive-inprogress": "arrived (mid-game)", "arrive-finished": "arrived (already done)",
    play: "pressed Play", "tutorial-done": "finished the tutorial", "tutorial-skip": "skipped the tutorial", finished: "finished the Daily" };
  const L = {
    "load-new": ["Arrivals", "Opened the page: brand-new visitor"], "load-unplayed": ["Arrivals", "Opened the page: hadn't played today"],
    "load-inprogress": ["Arrivals", "Opened the page: game in progress"], "load-finished": ["Arrivals", "Opened the page: already done today"],
    "arrive-homescreen": ["Arrivals", "Opened from the Home Screen icon"],
    practice: ["Tutorial", "Started practice"], "tutorial-replay": ["Tutorial", "Replayed the tutorial"],
    "tutorial-at-guess": ["Tutorial", "Step reached: picked a word"], "tutorial-at-cross": ["Tutorial", "Step reached: pressed Guess"], "tutorial-at-free": ["Tutorial", "Step reached: crossed a word out"],
    "solved-grid-1": ["Daily", "Solved grid 1"], "solved-grid-2": ["Daily", "Solved grid 2"], "solved-grid-3": ["Daily", "Solved grid 3"],
    "splash-stats": ["Start screen", "Opened stats"], "splash-help": ["Start screen", "Opened How to play"], "preview-play": ["Start screen", "Stats preview: pressed Play"],
    "board-open": ["Leaderboard", "Opened the leaderboard"], "board-name": ["Leaderboard", "Saved a name"], "board-daily": ["Leaderboard", "Picked the Daily board"], "board-speed": ["Leaderboard", "Picked the Speed board"],
    "shared-image": ["Sharing", "Shared the score picture"], "ratings-shared": ["Sharing", "Shared their grid ratings"],
    "speed-unlock-share": ["Speed", "Shared to unlock Speed"], "speed-locked-tap": ["Speed", "Tapped Speed while locked"], "speed-gift": ["Speed", "Got Speed from a friend's link"],
    "past-open": ["Past games", "Opened past games"], "past-play": ["Past games", "Played a past game"],
    "transfer-code": ["Moving progress", "Made a code"], "transfer-claim": ["Moving progress", "Used a code"],
    "homescreen-hint-shown": ["Home Screen tip", "Saw the tip"], "homescreen-hint-dismiss": ["Home Screen tip", "Closed the tip"],
    contact: ["Other", "Tapped the contact email"]
  };
  const GAMES = { speed: "Speed", sunday: "Friday special", archive: "Past game", mini: "Unstruck 12" };
  const ORDER = ["Arrivals", "Start screen", "Tutorial", "Daily", "Leaderboard", "Sharing", "Speed", "Past games", "Ratings", "Settings", "Ads (all)", "Ad puzzle", "Moving progress", "Home Screen tip", "Other"];
  const label = name => {
    if (L[name]) return L[name];
    const cut = name.indexOf("-"), g = GAMES[name.slice(0, cut)];
    if (g && L[name.slice(cut + 1)]) return [L[name.slice(cut + 1)][0], L[name.slice(cut + 1)][1] + " (" + g + ")"];
    if (name.startsWith("ad-")) {
      const rest = name.slice(3);
      if (STEP[rest]) return ["Ads (all)", STEP[rest]];
      const s = Object.keys(STEP).find(k => rest.endsWith("-" + k));
      if (s) return ["Ad: " + rest.slice(0, -s.length - 1), STEP[s]];
    }
    if (name.startsWith("adpuzzle-")) {
      const AP = { start: "Got the ad's puzzle", picked: "Picked a word", guessed: "Made a guess", solved: "Solved it", next: "Went on to the Daily" }, k = name.slice(9);
      return ["Ad puzzle", AP[k] || "Puzzle: " + k];
    }
    if (name.startsWith("tutorial-skip-")) return ["Tutorial", "Skipped at: " + name.slice(14)];
    if (name.startsWith("rated-")) { const p = name.slice(6).split("-"), n = p.pop(); return ["Ratings", p.join("-") + ": " + n + " star" + (n === "1" ? "" : "s")]; }
    if (name.startsWith("setting-board-grids-")) return ["Settings", "Leaderboard grids: " + name.slice(20)];
    if (name.startsWith("setting-board-avg-")) return ["Settings", "Leaderboard averages: " + name.slice(18)];
    return ["Other", name];
  };
  const groups = {};
  const KEYS = ["splash-play", "started", "finished", "tutorial-start", "tutorial-done", "shared", "arrive-friend"];
  for (const e of D.events || []) { if (KEYS.includes(e.name)) continue; const [g, l] = label(e.name); (groups[g] ||= []).push({ ...e, l }); }
  const names = Object.keys(groups).sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b));
  $("ev").innerHTML = names.length ? "<tr><th>Event</th><th>Players</th><th>Days</th></tr>" + names.map(g =>
    '<tr><th colspan="3" style="text-align:left;color:var(--text);padding-top:12px">' + g + "</th></tr>" +
    groups[g].map(e => '<tr><td title="' + e.name + '">' + e.l + "</td><td>" + e.players + "</td><td>" + e.playerDays + "</td></tr>").join("")).join("")
    : '<tr><td class="muted">Nothing yet in this range.</td></tr>';
}
{
  const R = D.retention || [], sum = k => R.reduce((a, r) => a + (r[k] || 0), 0);
  const cell = (n, size, done) => n == null || !size ? "<td>–</td>" : '<td' + (done ? "" : ' style="color:var(--muted)"') + ">" + Math.round(n / size * 100) + "% <span class='muted'>(" + n + ")</span></td>";
  const full = k => R.filter(r => r[k + "Done"] && r.size);
  const avg = k => { const rs = full(k), sz = rs.reduce((a, r) => a + r.size, 0); return sz ? Math.round(rs.reduce((a, r) => a + r[k], 0) / sz * 100) + "%" : "–"; };
  // The same for those who finished on their first day.
  const favg = (k, w) => { const rs = R.filter(r => r[w + "Done"] && r.fin), sz = rs.reduce((a, r) => a + r.fin, 0); return sz ? Math.round(rs.reduce((a, r) => a + (r[k] || 0), 0) / sz * 100) + "%" : "–"; };
  $("ret").innerHTML = "<tr><th>First day</th><th>New players</th><th>Next day</th><th>Within 7 days</th><th>Within 14 days</th><th>Finished day 1</th><th>Of those: next day</th><th>Of those: within 7</th></tr>" +
    "<tr><td><b>All finished windows</b></td><td><b>" + sum("size") + "</b></td><td><b>" + avg("d1") + "</b></td><td><b>" + avg("d7") + "</b></td><td><b>" + avg("d14") + "</b></td><td><b>" + sum("fin") + "</b></td><td><b>" + favg("f1", "d1") + "</b></td><td><b>" + favg("f7", "d7") + "</b></td></tr>" +
    R.slice().reverse().map(r => "<tr><td>" + wk(r.day) + " " + short(r.day) + "</td><td>" + r.size + "</td>" + cell(r.d1, r.size, r.d1Done) + cell(r.d7, r.size, r.d7Done) + cell(r.d14, r.size, r.d14Done) + "<td>" + (r.fin || 0) + "</td>" + cell(r.f1, r.fin, r.d1Done) + cell(r.f7, r.fin, r.d7Done) + "</tr>").join("");
}
const vs = d => d.visitors ? Math.round(d.finished / d.visitors * 100) + "%" : "–";
$("tbl").innerHTML = "<tr><th>Day</th><th>Visitors</th><th>Pressed Play</th><th>Finished</th><th>Finished / visitors</th><th>New players</th><th>Avg score</th><th>Avg time</th></tr>" +
  days.slice().reverse().map(d => "<tr><td>" + wk(d.day) + " " + short(d.day) + "</td><td>" + (d.visitors || "–") + "</td><td>" + (d.played || "–") + "</td><td>" + d.finished + "</td><td>" + vs(d) + "</td><td>" + d.newPeople + "</td><td>" + n1(d.avgGuesses) + "</td><td>" + fmtT(d.avgTime) + "</td></tr>").join("");
</script></body></html>`;
  return new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

// ---- /admin?view=key: the numbers that matter, by day and by ad -------------
async function adminKey(url, stub, env = {}, loggedIn = false) {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const to = iso.test(url.searchParams.get("to") || "") ? url.searchParams.get("to") : easternDate();
  let from = iso.test(url.searchParams.get("from") || "") ? url.searchParams.get("from") : easternDate(-6);
  if (from > to) from = to;
  const [data, goat, rem] = await Promise.all([stub.adminStats(from, to), goatStats(env, from, to), stub.remindStats().catch(() => ({}))]);
  const esc = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const K = {
    days: data.days.map(d => ({ day: d.day, visitors: d.visitors, newPeople: d.newPeople, played: d.played, finished: d.finished })),
    keyEvents: data.keyEvents || [], ads: data.ads || [], noAd: data.noAd || null, funnel: data.funnel || null,
    uniqueVisitors: data.uniqueVisitors, newInRange: data.newInRange, visitsStart: data.visitsStart, eventsStart: data.eventsStart, goat
  };
  const json = JSON.stringify(K).replace(/</g, "\\u003c");
  const quick = n => { const f = easternDate(-(n - 1)); return `<a class="chip${from === f && to === easternDate() ? " on" : ""}" href="/admin?view=key&from=${f}&to=${easternDate()}">${n} days</a>`; };
  const body = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Unstruck key stats</title>
<style>
${STATS_CSS}
dl{margin:0;display:grid;grid-template-columns:max-content 1fr;gap:6px 14px;font-size:13px}dt{font-weight:700}dd{margin:0;color:var(--muted)}
tr.sum td{font-weight:700;border-top:2px solid var(--line)}tr.dim td{color:var(--muted)}
#byDay td:first-child,#byDay th:first-child,#byAd td:first-child,#byAd th:first-child{position:sticky;left:0;background:var(--panel);z-index:1}
</style></head><body>
${adminTabs("key", loggedIn)}
<h1>Key stats</h1>
<div style="background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin:0 0 14px">
  <b>Daily reminders</b> <span class="muted">(all time, emails never shown here)</span>
  <div style="display:flex;flex-wrap:wrap;gap:6px 18px;margin-top:6px;font-size:14px">
    <span>Signed up and confirmed: <b>${rem.active || 0}</b></span>
    <span>Waiting to confirm: <b>${rem.pending || 0}</b></span>
    <span>Stopped: <b>${rem.unsub || 0}</b></span>
    <span>Paused (7 days unplayed): <b>${rem.paused || 0}</b></span>
    <span>Reminders sent: <b>${rem.sent || 0}</b></span>
    <span>Phone notifications on: <b>${rem.push || 0}</b> (sent ${rem.pushSent || 0})</span>
    <span>Notification sign-ups: <b>${rem.pushToday || 0}</b> in the last day, <b>${rem.pushWeek || 0}</b> in the last 7 days</span>
    <span class="muted">New sign-ups: ${rem.today || 0} in the last day, ${rem.week || 0} in the last 7 days</span>
  </div>
</div>
<form method="get" action="/admin"><input type="hidden" name="view" value="key">
  <label class="muted">From <input type="date" name="from" value="${esc(from)}"></label>
  <label class="muted">To <input type="date" name="to" value="${esc(to)}"></label><button>Show</button>
  ${quick(7)}${quick(14)}${quick(30)}${quick(90)}</form>
<p class="muted">New York days. A visitor is one browser that opened the game that day (counted from ${esc(data.visitsStart || "today")}; tutorial, shared and friend columns from ${esc(data.eventsStart || "today")}).</p>
<div class="tiles" id="tiles"></div>
<h2>By day</h2>
<div class="card wrap"><table id="byDay"></table></div>
<h2>By ad</h2>
<div class="card wrap"><table id="byAd"></table><p class="muted" style="margin:6px 0 0">An ad is the utm_content name in its link. Each visitor counts once a day.</p></div>
<h2>Where new players stop</h2>
<div class="card wrap"><div class="ctl"><select id="fGroup" aria-label="Which new players"></select></div><table id="funnel"></table>
<p class="muted" style="margin:6px 0 0">Players seen for the first time in this range (from ${esc((data.funnel && data.funnel.from) || data.eventsStart || "today")}), on their first day. <b>Reached</b>: got to that step. <b>Stopped</b>: it was the furthest they got (red: where the most stop). The tutorial steps and solved grids are counted from Dec 4, afternoon.</p></div>
<h2>GoatCounter</h2>
<div class="card wrap"><table id="goat"></table><div id="goatRefs"></div><p class="muted" style="margin:6px 0 0" id="goatNote">GoatCounter counts a person once per page or event, per visit, and misses people with ad blockers, so its numbers differ a little from the tables above. Share: compared with its visitors (first row).</p></div>
<h2>What the columns mean</h2>
<div class="card"><dl>
<dt>Visitors</dt><dd>Browsers that opened the game that day (each once a day).</dd>
<dt>New</dt><dd>Visitors seen for the first time ever that day.</dd>
<dt>Pressed Play</dt><dd>Tapped Play on the start screen.</dd>
<dt>Play rate</dt><dd>Pressed Play ÷ Visitors.</dd>
<dt>Finished</dt><dd>Finished all three grids of the Daily.</dd>
<dt>Finish rate</dt><dd>Finished ÷ Visitors.</dd>
<dt>Tutorial done</dt><dd>Finished the practice tutorial (new players).</dd>
<dt>Shared</dt><dd>Pressed Share on the results.</dd>
<dt>From a friend</dt><dd>Opened a link a friend shared.</dd>
<dt>Stopped</dt><dd>New players whose furthest step on their first day was this one.</dd>
</dl></div>
<script>
const D = ${json};
const $ = id => document.getElementById(id);
const days = D.days;
const n1 = v => v == null || !isFinite(v) ? "–" : v.toFixed(1);
const pct = (a, b) => b ? Math.round(a / b * 100) + "%" : "–";
const short = d => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const wk = d => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
const ev = {};
for (const e of D.keyEvents) (ev[e.day] ||= {})[e.name] = e.n;
const hasVisits = d => D.visitsStart && d >= D.visitsStart, hasEvents = d => D.eventsStart && d >= D.eventsStart;
const sum = (k, f) => days.reduce((a, d) => a + (f ? f(d) : d[k] || 0), 0);
const tv = sum("visitors"), tp = sum("played"), tf = days.filter(d => hasVisits(d.day)).reduce((a, d) => a + d.finished, 0);
const te = k => days.reduce((a, d) => a + ((ev[d.day] || {})[k] || 0), 0);
const tile = (v, l) => '<div class="tile"><b>' + v + '</b><span>' + l + '</span></div>';
$("tiles").innerHTML = [tile(D.uniqueVisitors, "unique visitors"), tile(D.newInRange, "new visitors"), tile(pct(tp, tv), "play rate"), tile(pct(tf, tv), "finish rate"),
  tile(n1(tv / days.length), "visitors per day"), tile(te("shared"), "shares")].join("");
const cell = v => "<td>" + v + "</td>";
const row = (label, d, cls) => {
  const v = hasVisits(d.day), e = hasEvents(d.day), x = ev[d.day] || {};
  return "<tr" + (cls ? ' class="' + cls + '"' : "") + "><td>" + label + "</td>" + cell(v ? d.visitors : "–") + cell(v ? d.newPeople : "–") + cell(v ? d.played : "–") + cell(v ? pct(d.played, d.visitors) : "–") +
    cell(d.finished) + cell(v ? pct(d.finished, d.visitors) : "–") + cell(e ? x["tutorial-done"] || 0 : "–") + cell(e ? x.shared || 0 : "–") + cell(e ? x["arrive-friend"] || 0 : "–") + "</tr>";
};
const head = "<tr><th>Day</th><th>Visitors</th><th>New</th><th>Pressed Play</th><th>Play rate</th><th>Finished</th><th>Finish rate</th><th>Tutorial done</th><th>Shared</th><th>From a friend</th></tr>";
const total = { day: D.visitsStart || "9999", visitors: tv, newPeople: sum("newPeople"), played: tp, finished: tf };
const totalRow = '<tr class="sum"><td>All days</td>' + cell(tv) + cell(total.newPeople) + cell(tp) + cell(pct(tp, tv)) + cell(tf) + cell(pct(tf, tv)) + cell(te("tutorial-done")) + cell(te("shared")) + cell(te("arrive-friend")) + "</tr>";
$("byDay").innerHTML = head + days.slice().reverse().map(d => row(wk(d.day) + " " + short(d.day), d)).join("") + totalRow;
const clean = t => String(t).replace(/[<>&"]/g, "");
const adRow = (a, label, cls) => "<tr" + (cls ? ' class="' + cls + '"' : "") + "><td>" + label + "</td>" + cell(a.visitors) + cell(a.newPeople) + cell(a.played) + cell(pct(a.played, a.visitors)) + cell(a.finished) + cell(pct(a.finished, a.visitors)) + "</tr>";
$("byAd").innerHTML = "<tr><th>Ad</th><th>Visitors</th><th>New</th><th>Pressed Play</th><th>Play rate</th><th>Finished</th><th>Finish rate</th></tr>" +
  (D.ads.length ? D.ads.map(a => adRow(a, clean(a.ad))).join("") : '<tr><td class="muted" colspan="7">No ad visitors in this range yet.</td></tr>') +
  (D.noAd && D.noAd.visitors ? adRow(D.noAd, "Not from an ad", "dim") : "");
// ---- where new players stop ---------------------------------------------------
{
  const F = D.funnel;
  const LABEL = { arrived: "Opened the game", "splash-play": "Pressed Play", "tutorial-start": "Saw the welcome card", "welcome-closed": "Closed the welcome card", "tutorial-at-guess": "Picked a word",
    "adpuzzle-start": "Got the ad's puzzle", "adpuzzle-picked": "Ad puzzle: picked a word", "adpuzzle-guessed": "Ad puzzle: guessed",
    "adpuzzle-solved": "Ad puzzle: solved", "adpuzzle-next": "Went on to the Daily",
    started: "Made a first guess", "tutorial-at-free": "Crossed one out", "solved-grid-1": "Solved grid 1", "solved-grid-2": "Solved grid 2", finished: "Finished all 3" };
  const gname = g => g.name === "all" ? "All new players" : g.name === "noad" ? "Not from an ad" : g.name === "ads" ? "From any ad" : g.name === "adpuzzle" ? "Got an ad's puzzle" : g.name === "ab:long" ? "A/B: long welcome card" : g.name === "ab:short" ? "A/B: short welcome card" : "Ad: " + clean(g.name.slice(3));
  if (!F || !F.groups.length) {
    $("fGroup").style.display = "none";
    $("funnel").innerHTML = '<tr><td class="muted">No new players in this range yet.</td></tr>';
  } else {
    const rank = g => g.name === "all" ? 0 : g.name === "noad" ? 1 : g.name === "ads" ? 2 : g.name.startsWith("ab:") ? 3 : g.name === "adpuzzle" ? 4 : 5;
    const groups = F.groups.slice().sort((a, b) => rank(a) - rank(b) || b.n - a.n);
    $("fGroup").innerHTML = groups.map((g, i) => '<option value="' + i + '">' + gname(g) + " (" + g.n + ")</option>").join("");
    const draw = () => {
      const g = groups[+$("fGroup").value || 0], steps = g.steps || F.steps, last = steps.length - 1;
      const worst = Math.max(0, ...g.stopped.slice(0, last));
      $("funnel").innerHTML = "<tr><th>Step</th><th>Reached</th><th>%</th><th>Stopped</th></tr>" +
        steps.map((st, i) => "<tr><td>" + LABEL[st] + "</td>" + cell(g.reached[i]) + cell(pct(g.reached[i], g.n)) +
          (i === last ? cell("") : "<td" + (worst && g.stopped[i] === worst ? ' style="color:#e5484d;font-weight:700"' : "") + ">" + (g.stopped[i] || "–") + "</td>") + "</tr>").join("") +
        '<tr class="dim"><td>Hid the tips</td>' + cell(g.skipped) + cell(pct(g.skipped, g.n)) + cell("") + "</tr>";
    };
    $("fGroup").addEventListener("change", draw);
    draw();
  }
}
// ---- GoatCounter's key numbers ----------------------------------------------
{
  const G = D.goat || {}, nDays = days.length || 1;
  const clean = t => String(t).replace(/[<>&"]/g, "");
  if (G.missing || G.error) {
    $("goat").innerHTML = "";
    $("goatNote").innerHTML = G.error ? "Couldn't load GoatCounter: " + clean(G.error)
      : "To show GoatCounter's numbers here: in GoatCounter open <b>Settings &rarr; API</b> and make a key with <b>Read statistics</b> ticked. Then in Cloudflare open <b>Workers &amp; Pages &rarr; play &rarr; Settings &rarr; Variables and Secrets</b>, add a <b>Secret</b> named <b>GOATCOUNTER_TOKEN</b> with that key, and deploy.";
  } else {
    const KEY = [["splash-play", "Pressed Play"], ["tutorial-start", "Started the tutorial"], ["tutorial-done", "Finished the tutorial"],
      ["started", "Started the Daily (first guess)"], ["finished", "Finished the Daily"], ["shared", "Shared"], ["arrive-friend", "Came from a friend's link"],
      ["adpuzzle-start", "Got the ad's puzzle"], ["adpuzzle-picked", "Ad puzzle: picked a word"], ["adpuzzle-guessed", "Ad puzzle: guessed"],
      ["adpuzzle-solved", "Ad puzzle: solved"], ["adpuzzle-next", "Ad puzzle: went on to the Daily"], ["solved-grid-1", "Solved grid 1"]];
    const GAMES = { speed: "Speed", sunday: "Friday grid 4", mini: "Unstruck 12", archive: "Past game" };
    const hits = G.hits || [], by = {};
    for (const h of hits) if (h.event) by[h.path] = (by[h.path] || 0) + h.count;
    const visitors = hits.filter(h => !h.event).reduce((a, h) => a + h.count, 0);
    const rows = [["Visitors (opened the page)", visitors, true]];
    for (const [k, l] of KEY) rows.push([l, by["unstruck-" + k] || 0]);
    for (const g of Object.keys(GAMES)) for (const [k, l] of KEY) { const n = by["unstruck-" + g + "-" + k]; if (n) rows.push([l.replace(" the Daily", "").replace(" (first guess)", "") + " (" + GAMES[g] + ")", n]); }
    $("goat").innerHTML = "<tr><th>Key numbers</th><th>Total</th><th>Per day</th><th>Share</th></tr>" +
      rows.map(([l, n, top]) => "<tr><td>" + (top ? "<b>" + l + "</b>" : l) + "</td><td>" + n + "</td><td>" + n1(n / nDays) + "</td><td>" + (top ? "–" : pct(n, visitors)) + "</td></tr>").join("");
    const refs = (G.refs || []).filter(r => r.count).sort((a, b) => b.count - a.count);
    $("goatRefs").innerHTML = refs.length ? '<table style="margin-top:12px"><tr><th>Where visitors came from</th><th>Visitors</th></tr>' +
      refs.map(r => "<tr><td>" + (clean(r.name) || "Direct / unknown") + "</td><td>" + r.count + "</td></tr>").join("") + "</table>" : "";
  }
}
</script></body></html>`;
  return new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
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
  const [now, prev] = await Promise.all([stub.adminStats(easternDate(-7), easternDate(-1)), stub.adminStats(easternDate(-14), easternDate(-8))]);
  const esc = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const time = ms => (ms == null ? "–" : `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`);
  const n1 = v => (v == null ? "–" : v.toFixed(1));
  const delta = (a, b) => (b ? ` <span style="color:${a >= b ? "#2f7d3f" : "#b3261e"}">(${a >= b ? "+" : ""}${Math.round((a - b) / b * 100)}%)</span>` : "");
  const short = d => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  // Retention over the days whose window is complete.
  const ret = k => { const rs = (now.retention || []).filter(r => r.size && r[`${k}Done`]); const n = rs.reduce((a, r) => a + r.size, 0); return n ? `${Math.round(rs.reduce((a, r) => a + r[k], 0) / n * 100)}% <span style="color:#777">(of ${n})</span>` : "–"; };
  const row = (label, value) => `<tr><td style="padding:4px 12px 4px 0;color:#555">${label}</td><td style="padding:4px 0;font-weight:700">${value}</td></tr>`;
  const days = now.days.map(d => `<tr><td style="padding:3px 10px 3px 0">${short(d.day)}</td><td align="right" style="padding:3px 10px">${d.visitors || "–"}</td><td align="right" style="padding:3px 10px">${d.played || "–"}</td><td align="right" style="padding:3px 10px">${d.finished}</td><td align="right" style="padding:3px 10px">${d.newPeople}</td><td align="right" style="padding:3px 0 3px 10px">${n1(d.avgGuesses)}</td></tr>`).join("");
  const ads = (now.ads || []).map(a => `<tr><td style="padding:3px 10px 3px 0">${esc(a.ad)}</td><td align="right" style="padding:3px 10px">${a.visitors}</td><td align="right" style="padding:3px 10px">${a.played}</td><td align="right" style="padding:3px 0 3px 10px">${a.finished}</td></tr>`).join("");
  const busiest = now.days.reduce((a, d) => (d.finished > (a?.finished ?? -1) ? d : a), null);
  const subject = `Unstruck week of ${short(now.from)}: ${now.finishes} finishes, ${now.newInRange} new players`;
  const html = `<!doctype html><html><body style="margin:0;padding:20px;font:15px/1.45 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#222;background:#f6f3ee">
<div style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:20px 22px">
<h1 style="font-size:20px;margin:0 0 2px">Unstruck: last week</h1>
<div style="color:#777;font-size:13px;margin-bottom:14px">${short(now.from)} to ${short(now.to)} (New York days). In brackets: change from the week before.</div>
<table style="border-collapse:collapse">
${row("Finishes", `${now.finishes}${delta(now.finishes, prev.finishes)}`)}
${row("Players who finished", `${now.uniqueFinishers}${delta(now.uniqueFinishers, prev.uniqueFinishers)}`)}
${row("New players", `${now.newInRange}${delta(now.newInRange, prev.newInRange)}`)}
${row("Returning players", `${now.returning}${delta(now.returning, prev.returning)}`)}
${row("Finished on 2+ days", now.multiDay)}
${row("Busiest day", busiest ? `${short(busiest.day)} (${busiest.finished})` : "–")}
${row("Average score", n1(now.avgGuesses))}
${row("Median time", time(now.medianTime))}
${row("Back the next day", ret("d1"))}
${row("Back within 7 days", ret("d7"))}
${row("Speed runs", now.speedRuns)}
${row("Players ever seen", now.allPeople)}
</table>
<h2 style="font-size:16px;margin:18px 0 6px">Each day</h2>
<table style="border-collapse:collapse;font-size:14px"><tr style="color:#777"><td style="padding:3px 10px 3px 0">Day</td><td align="right" style="padding:3px 10px">Visitors</td><td align="right" style="padding:3px 10px">Play</td><td align="right" style="padding:3px 10px">Finished</td><td align="right" style="padding:3px 10px">New</td><td align="right" style="padding:3px 0 3px 10px">Avg</td></tr>${days}</table>
${ads ? `<h2 style="font-size:16px;margin:18px 0 6px">Ads</h2><table style="border-collapse:collapse;font-size:14px"><tr style="color:#777"><td style="padding:3px 10px 3px 0">Ad</td><td align="right" style="padding:3px 10px">Visitors</td><td align="right" style="padding:3px 10px">Play</td><td align="right" style="padding:3px 0 3px 10px">Finished</td></tr>${ads}</table>` : ""}
<p style="margin:18px 0 0"><a href="https://playunstruck.com/admin?view=stats" style="color:#2f6fcf">Open the full stats</a></p>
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
