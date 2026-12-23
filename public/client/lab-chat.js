// The test site's feedback chat (the game and the test lab, test site only): a tab on the
// screen's edge opens it over the game. A message carries what's on screen
// right then (the grid, the moves, the last taps and a copy of the page), so
// "make this bigger" needs no explaining. See worker/lab-chat.js.
(() => {
  if (!/staging|localhost|127\.0\.0\.1/.test(location.hostname)) return;
  const KEY = "labchat.key", READ = "labchat.read";
  const get = k => { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } };
  const set = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } };
  // The private link (#chat=code) connects this browser once.
  const takeLink = () => {
    const m = /[#&]chat=([a-z0-9]{26})/i.exec(location.hash);
    if (m) { set(KEY, m[1].toLowerCase()); history.replaceState(null, "", location.pathname + location.search); }
    return !!m;
  };
  takeLink();
  // The code from what was pasted: the code alone or the whole link.
  const codeIn = text => (/chat=([a-z0-9]{26})(?![a-z0-9])/i.exec(text) || /^([a-z0-9]{26})$/i.exec(text.replace(/\s+/g, "")))?.[1].toLowerCase() || "";

  const host = document.createElement("div");
  host.id = "labChat";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>
    :host { all: initial; }
    * { box-sizing: border-box; font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    [hidden] { display: none !important; }
    .tab { position: fixed; right: 0; top: 46%; z-index: 100000; width: 24px; height: 92px; padding: 0; border: 1px solid #55504a; border-right: 0; border-radius: 9px 0 0 9px; background: #ece4d6; color: #1b1a18; font-size: 12px; font-weight: 700; writing-mode: vertical-rl; transform: rotate(180deg); border-radius: 0 9px 9px 0; cursor: pointer; }
    .tab::before { content: ""; position: absolute; inset: -6px -6px -6px 0; }
    .tab i { position: absolute; left: 6px; bottom: 4px; width: 10px; height: 10px; border-radius: 50%; background: #d9463b; }
    .sheet { position: fixed; left: 0; right: 0; bottom: 0; z-index: 100001; margin: 0 auto; max-width: 520px; max-height: 56%; display: flex; flex-direction: column; background: #24221f; color: #f1ece2; border: 1px solid #45413b; border-bottom: 0; border-radius: 16px 16px 0 0; box-shadow: 0 -10px 30px rgba(0,0,0,.5); padding: 10px 12px calc(10px + env(safe-area-inset-bottom)); }
    .head { display: flex; align-items: center; gap: 8px; font-size: 13px; }
    .head b { font-size: 15px; } .head span { flex: 1; opacity: .7; }
    .x { width: 36px; height: 36px; border: 0; background: none; color: inherit; font-size: 22px; line-height: 1; cursor: pointer; }
    .list { flex: 1; min-height: 60px; overflow-y: auto; -webkit-overflow-scrolling: touch; display: flex; flex-direction: column; gap: 6px; padding: 6px 0; font-size: 14px; line-height: 1.4; }
    .m { max-width: 85%; padding: 7px 10px; border-radius: 12px; white-space: pre-wrap; overflow-wrap: anywhere; background: #3a3732; align-self: flex-start; }
    .m.you { align-self: flex-end; background: #3f6f49; }
    .note { opacity: .7; font-size: 12px; text-align: center; } .seen { align-self: flex-end; opacity: .6; font-size: 11px; }
    .where { font-size: 12px; opacity: .7; padding: 2px 0 6px; }
    form { display: flex; gap: 8px; align-items: flex-end; }
    textarea { flex: 1; min-width: 0; height: 44px; resize: none; padding: 11px 12px; font-size: 16px; line-height: 1.3; color: inherit; background: #171614; border: 1px solid #55504a; border-radius: 12px; }
    .send { height: 44px; padding: 0 16px; border: 0; border-radius: 12px; background: #f1ece2; color: #1b1a18; font-size: 15px; font-weight: 700; cursor: pointer; } .send:disabled { opacity: .45; }
  </style>
  <button type="button" class="tab" aria-label="Feedback to Claude">Feedback<i hidden></i></button>
  <div class="sheet" role="dialog" aria-label="Feedback to Claude" hidden>
    <div class="head"><b>Feedback</b><span></span><button type="button" class="x" aria-label="Close">&times;</button></div>
    <div class="list" aria-live="polite"></div><div class="where"></div>
    <form><textarea maxlength="4000" aria-label="Your message"></textarea><button class="send">Send</button></form>
  </div>`;
  const $ = s => root.querySelector(s);
  const tab = $(".tab"), dot = $(".tab i"), sheet = $(".sheet"), list = $(".list"), box = $("textarea"), status = $(".head span");
  // The game must not react to anything typed or tapped in here.
  for (const type of ["keydown", "keyup", "keypress", "click", "pointerdown", "pointerup", "pointermove", "touchstart", "touchmove", "touchend", "mousedown", "mouseup", "input", "submit"]) host.addEventListener(type, e => e.stopPropagation());

  // The last taps in the game, newest last.
  const taps = [];
  document.addEventListener("pointerdown", e => {
    if (e.composedPath().includes(host)) return;
    const el = e.target.closest?.("button, a, input, label, [data-word]") || e.target;
    taps.push({ at: Date.now(), on: `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${typeof el.className === "string" && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 3).join(".")}` : ""}`, text: (el.innerText || "").trim().slice(0, 40), x: Math.round(e.clientX), y: Math.round(e.clientY) });
    if (taps.length > 12) taps.shift();
  }, true);

  const now = () => { try { return window.unstruckLabState?.() || {}; } catch (e) { return {}; } };
  function where() {
    const s = now();
    const grid = s.count > 1 ? `grid ${s.current + 1} of ${s.count}` : "";
    if (s.lab) return `${s.lab.label}${s.done ? ", results" : grid ? `, ${grid}` : ""}`;
    const open = document.querySelector("#dailyPickScreen .dp-sv-h, #dpEnd")?.textContent.trim().slice(0, 40);
    if (document.querySelector(".dp-welcome")) return "The welcome card";
    if (s.tutorial?.saying) return `${s.tutorial.tour ? "Tour" : "Tip"}: "${s.tutorial.saying.replace(/\s+/g, " ").slice(0, 60)}"`;
    if (open) return open;
    if (s.labPage) return "The test lab's list";
    if (s.start) return "The start screen";
    return s.done ? "The results" : grid ? `G${grid.slice(1)}` : "This screen";
  }
  function snapshot() {
    const body = document.body.cloneNode(true);
    body.querySelectorAll("script, #labChat").forEach(e => e.remove());
    const now_ = Date.now();
    return {
      where: where(), state: now(), taps: taps.map(({ at, ...t }) => ({ ...t, secondsAgo: Math.round((now_ - at) / 1000) })),
      screen: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, scrollY: Math.round(scrollY), inner: document.getElementById("dailyPickScreen")?.scrollTop || 0 },
      agent: navigator.userAgent, script: document.querySelector("script[data-lab]")?.src || "", rootClass: document.documentElement.className,
      page: body.outerHTML.slice(0, 500000)
    };
  }

  const api = async (query, body) => {
    const res = await fetch(`/api/labchat${query}`, { method: body ? "POST" : "GET", cache: "no-store", headers: { "Content-Type": "application/json", "X-Lab-Key": get(KEY) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, ...(await res.json().catch(() => ({}))) };
  };
  let messages = [], seen = 0, timer = null, sending = false;
  const connected = () => get(KEY).length === 26;
  const waiting = () => messages.length > 0 && messages[messages.length - 1].who === "you";
  function draw() {
    const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    list.replaceChildren(...messages.map(m => { const d = document.createElement("div"); d.className = `m ${m.who === "you" ? "you" : ""}`; d.textContent = m.text; return d; }));
    if (!messages.length) { const d = document.createElement("div"); d.className = "note"; d.textContent = connected() ? "Say what to change. What's on your screen is sent along." : "This browser isn't connected yet. Paste your private feedback link below, once."; list.append(d); }
    if (waiting() && seen >= messages[messages.length - 1].id) { const d = document.createElement("div"); d.className = "seen"; d.textContent = "Seen"; list.append(d); }
    if (stick) list.scrollTop = list.scrollHeight;
    const last = messages[messages.length - 1]?.id || 0;
    if (!sheet.hidden && last) set(READ, String(last));
    dot.hidden = !messages.some(m => m.who === "claude" && m.id > Number(get(READ) || 0));
    box.placeholder = connected() ? "Type feedback" : "Paste your link";
  }
  async function load() {
    clearTimeout(timer);
    if (connected() && !document.hidden) {
      try {
        const res = await api(`?after=${messages[messages.length - 1]?.id || 0}`);
        if (res.status === 401) { set(KEY, ""); messages = []; status.textContent = "That link didn't work"; }
        else if (res.list) {
          const have = new Set(messages.map(m => m.id));
          messages.push(...res.list.filter(m => !have.has(m.id)));
          seen = res.seen;
          status.textContent = res.listening ? "Claude is listening" : "Claude is away. It's saved.";
        }
      } catch (e) { status.textContent = "Offline"; }
      draw();
    }
    // Often while it's open, slower while waiting for an answer, otherwise not at all.
    if (connected() && (!sheet.hidden || waiting())) timer = setTimeout(load, sheet.hidden ? 20000 : 5000);
  }
  function place() {
    const v = window.visualViewport;
    if (sheet.hidden || !v) return;
    sheet.style.bottom = `${Math.max(0, innerHeight - v.height - v.offsetTop)}px`; // (above the phone's keyboard)
    sheet.style.maxHeight = `${Math.round(v.height * .56)}px`;
  }
  window.visualViewport?.addEventListener("resize", place);
  window.visualViewport?.addEventListener("scroll", place);
  let whereTimer = null;
  const showWhere = () => { $(".where").textContent = connected() ? `About: ${where()}` : ""; };
  tab.addEventListener("click", () => { sheet.hidden = false; tab.hidden = true; showWhere(); whereTimer = setInterval(showWhere, 1000); draw(); list.scrollTop = list.scrollHeight; place(); load(); });
  $(".x").addEventListener("click", () => { sheet.hidden = true; tab.hidden = false; clearInterval(whereTimer); box.blur(); });
  box.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("form").requestSubmit(); } });
  $("form").addEventListener("submit", async e => {
    e.preventDefault();
    const text = box.value.trim();
    if (!text || sending) return;
    if (!connected()) {
      box.value = "";
      const code = codeIn(text);
      if (!code) { status.textContent = "That isn't the private link"; return; }
      status.textContent = ""; set(KEY, code); draw(); showWhere(); return load();
    }
    sending = true; $(".send").disabled = true;
    try {
      const res = await api("", { text, ctx: snapshot() });
      if (res.ok) { box.value = ""; list.scrollTop = list.scrollHeight; } else status.textContent = res.error || "Couldn't send. Try again.";
      if (res.status === 401) set(KEY, "");
    } catch (err) { status.textContent = "Couldn't send. Try again."; }
    sending = false; $(".send").disabled = false;
    await load();
    list.scrollTop = list.scrollHeight;
  });
  // The link tapped while the lab was already open here: no reload happens.
  window.addEventListener("hashchange", () => { if (takeLink()) { status.textContent = ""; showWhere(); draw(); load(); } });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
  document.body.appendChild(host);
  draw();
  load();
})();
