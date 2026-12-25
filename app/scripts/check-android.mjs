// On an emulator with the test build open: is the game loaded, does it know it's in the app,
// and are the phone features (reminders, haptics, share) there? (adb is set up by the workflow.)
import { execSync } from "node:child_process";
const sh = c => execSync(c, { encoding: "utf8" }).trim();
const wait = ms => new Promise(r => setTimeout(r, ms));
let page = null;
for (let i = 0; i < 20 && !page; i++) {
  await wait(3000);
  try {
    const pid = sh("adb shell pidof com.playunstruck.app");
    sh(`adb forward tcp:9333 localabstract:webview_devtools_remote_${pid}`);
    page = (await (await fetch("http://127.0.0.1:9333/json")).json()).find(p => /unstruck/.test(p.url));
  } catch { /* not up yet */ }
}
if (!page) throw new Error("The game never opened");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
let id = 0;
const run = code => new Promise(ok => {
  const me = ++id;
  const on = e => { const m = JSON.parse(e.data); if (m.id === me) { ws.removeEventListener("message", on); ok(m.result?.result?.value ?? JSON.stringify(m.result)); } };
  ws.addEventListener("message", on);
  ws.send(JSON.stringify({ id: me, method: "Runtime.evaluate", params: { expression: code, awaitPromise: true, returnByValue: true } }));
});
await wait(4000);
const got = JSON.parse(await run(`(async () => { const P = window.Capacitor?.Plugins || {}; const css = getComputedStyle(document.body);
  let buzz = "ok"; try { await P.Haptics.impact({ style: "LIGHT" }); } catch (e) { buzz = String(e.message || e); }
  let perm = ""; try { perm = (await P.LocalNotifications.checkPermissions()).display; } catch (e) { perm = "error " + e.message; }
  return JSON.stringify({ url: location.href, native: !!window.Capacitor?.isNativePlatform?.(), plugins: Object.keys(P), buzz, perm,
    inApp: document.documentElement.classList.contains("dp-in-app"), top: css.paddingTop, bottom: css.paddingBottom, bring: !!document.getElementById("dpAppBring"),
    words: document.querySelectorAll(".dp-word").length }); })()`));
console.log(got);
const missing = ["LocalNotifications", "Haptics", "Share"].filter(p => !got.plugins.includes(p));
if (!got.native || missing.length || got.buzz !== "ok" || !got.inApp || !got.words) { console.error("Not right:", missing); process.exit(1); }
process.exit(0);
