// Daily email reminders (opt-in, confirmed by email, one-tap unsubscribe).
// Sent through Resend (resend.com) from reminders@playunstruck.com, with
// replies going to hello@playunstruck.com. The Resend key is a Cloudflare
// Secret named RESEND_API_KEY on the Worker; without it nothing is sent.

export const REMIND_FROM = "Unstruck <reminders@playunstruck.com>";
export const REMIND_REPLY_TO = "hello@playunstruck.com";
export const REMIND_HOUR = 9; // local time, the player's own time zone
export const REMIND_PAUSE_AFTER = 7; // reminders in a row with no game: pause

export const emailOk = e => typeof e === "string" && e.length <= 200 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i.test(e);
export const tzOk = tz => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return typeof tz === "string" && tz.length < 60; } catch (e) { return false; } };

// The hour and the date where the player is.
export function localNow(tz, now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "numeric", hourCycle: "h23" }).formatToParts(now).map(p => [p.type, p.value]));
  return { hour: +parts.hour % 24, date: `${parts.year}-${parts.month}-${parts.day}` };
}

// The last hour a reminder can go out: none at night.
export const REMIND_LAST_HOUR = 21;
// Is a reminder for the puzzle of `day` (a New York date) due for this row
// (an email or a phone: its tz and last_sent)? Once per puzzle, from
// REMIND_HOUR on that same date where the player is, until 10 PM. In Asia and
// Australia the puzzle comes out after 9 AM, so it goes once it's out.
export function remindDue(row, day, now = new Date()) {
  if (row.last_sent === day) return false;
  const { hour, date } = localNow(row.tz, now);
  return date === day && hour >= REMIND_HOUR && hour <= REMIND_LAST_HOUR;
}
// Signed up after today's reminder went out? Then the first one comes
// tomorrow: the value for last_sent.
export function remindFirst(tz, day, now = new Date()) {
  const { hour, date } = localNow(tz, now);
  return date === day && hour >= REMIND_HOUR ? day : "";
}

export async function sendEmail(env, { to, subject, html, text, unsubscribe }) {
  const key = (env.RESEND_API_KEY || "").trim();
  if (!key) return { error: "no key" };
  const headers = unsubscribe ? { "List-Unsubscribe": `<${unsubscribe}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : undefined;
  const res = await fetch("https://api.resend.com/emails", {
    signal: AbortSignal.timeout(10000), // a slow Resend doesn't hold up the rest
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: REMIND_FROM, to: [to], reply_to: REMIND_REPLY_TO, subject, html, text, ...(headers ? { headers } : {}) })
  });
  if (!res.ok) return { error: `resend ${res.status}: ${(await res.text()).slice(0, 200)}` };
  return { ok: true };
}

const esc = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// One simple layout for both emails: the game's dark card, one button.
function layout(title, lines, button, footer) {
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f4efe6">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4efe6;padding:28px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#22201e;border-radius:18px;color:#f1ece2;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif">
<tr><td style="padding:28px 28px 8px;font-weight:900;letter-spacing:.14em;font-size:15px">UNSTRUCK</td></tr>
<tr><td style="padding:6px 28px 0;font-size:24px;font-weight:800;line-height:1.25">${esc(title)}</td></tr>
${lines.map(l => `<tr><td style="padding:10px 28px 0;font-size:16px;line-height:1.5;color:#d9d2c5">${l}</td></tr>`).join("")}
<tr><td style="padding:22px 28px 26px"><a href="${esc(button.href)}" style="display:inline-block;background:#f1ece2;color:#1c1b19;text-decoration:none;font-weight:800;font-size:17px;padding:14px 26px;border-radius:12px">${esc(button.label)}</a></td></tr>
</table>
<p style="max-width:440px;margin:14px auto 0;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;font-size:12.5px;line-height:1.5;color:#6d665a">${footer}</p>
</td></tr></table></body></html>`;
}

export function confirmEmail(site, token) {
  const yes = `${site}/api/remind/confirm?t=${token}`;
  return {
    subject: "Confirm your daily Unstruck reminder",
    html: layout("One tap to turn on your reminder", ["You asked for a short daily email when a new Unstruck puzzle is ready. Tap below to confirm."], { href: yes, label: "Yes, remind me" },
      "Didn't ask for this? Just ignore this email and you won't hear from us."),
    text: `You asked for a daily Unstruck reminder. Confirm here: ${yes}\n\nDidn't ask for this? Ignore this email.`
  };
}

export function reminderEmail(site, token, { number, streak }) {
  const play = `${site}/?ref=reminder&utm_source=email&utm_medium=reminder`;
  const stop = `${site}/api/remind/stop?t=${token}`;
  const lines = [streak >= 2 ? `Your streak is at <b style="color:#f1ece2">${streak} days</b>. Keep it going!` : "Three new grids are waiting. About three minutes."];
  return {
    subject: `Unstruck #${number} is ready`,
    html: layout(`Today's puzzle is ready`, lines, { href: play, label: `Play Unstruck #${number}` },
      `You get this because you asked for a daily reminder. <a href="${esc(stop)}" style="color:#6d665a">Stop these emails</a>.`),
    text: `Unstruck #${number} is ready. ${streak >= 2 ? `Your streak: ${streak} days. ` : ""}Play: ${play}\n\nStop these emails: ${stop}`,
    unsubscribe: stop
  };
}

export function remindPage(title, body, site) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#1b1a18;color:#f1ece2;font:16px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif}.c{max-width:380px;margin:24px;padding:28px;border-radius:18px;background:#22201e;text-align:center}h1{font-size:22px;margin:0 0 10px}p{color:#d9d2c5;margin:0 0 18px}a.b{display:inline-block;background:#f1ece2;color:#1c1b19;text-decoration:none;font-weight:800;padding:12px 22px;border-radius:12px}</style></head>
<body><div class="c"><h1>${esc(title)}</h1><p>${body}</p><a class="b" href="${esc(site)}/">Play Unstruck</a></div></body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
