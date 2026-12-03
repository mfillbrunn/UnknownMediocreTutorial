// client/secret-games.js -- every game on the hub but Cuddle sits behind a
// "Secret games" button that asks for a password (checked by the server,
// POST /api/secret-games). Once it's right, the games stay open on this
// device (localStorage). The games are hidden by css/secret-games.css until
// the html element carries .umt-secret-open, set here before first paint.
(function () {
  "use strict";

  const KEY = "umt-secret-games-v1";
  const HIDDEN = ["hubVowelPlayBtn", "hubDailyPickBtn", "hubWordokuBtn"];

  function isOpen() {
    try { return localStorage.getItem(KEY) === "open"; } catch (e) { return false; }
  }
  function remember() {
    try { localStorage.setItem(KEY, "open"); } catch (e) { /* only for this visit */ }
  }
  function markOpen() { document.documentElement.classList.add("umt-secret-open"); }

  if (isOpen()) markOpen();

  const LOCK = '<svg viewBox="0 0 24 24" focusable="false"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/><path d="M12 14.5v2.5"/></svg>';

  function addButton() {
    const cuddle = document.getElementById("cuddleBtn");
    const list = cuddle && cuddle.parentElement;
    if (!list || document.getElementById("hubSecretGamesBtn")) return;
    const button = document.createElement("button");
    button.id = "hubSecretGamesBtn";
    button.type = "button";
    button.className = "menu-btn menu-action-btn game-hub-btn umt-secret-btn";
    button.innerHTML = '<span class="menu-action-icon" aria-hidden="true">' + LOCK + "</span>"
      + '<span class="menu-action-copy"><span class="menu-action-title">Secret games</span>'
      + '<span class="menu-action-subtitle">Needs a password</span></span>'
      + '<span class="menu-action-chevron" aria-hidden="true"><svg viewBox="0 0 20 20" focusable="false"><path d="m7 4 6 6-6 6"/></svg></span>';
    // After Cuddle, before the (hidden) other games.
    let after = cuddle;
    while (after.nextSibling && after.nextSibling.nodeType === 8) after = after.nextSibling; // past the CUDDLE_MODE comment
    list.insertBefore(button, after.nextSibling);
    button.addEventListener("click", openDialog);
  }

  let dialog = null;
  function closeDialog() {
    if (dialog) dialog.remove();
    dialog = null;
  }

  function openDialog() {
    closeDialog();
    dialog = document.createElement("div");
    dialog.className = "umt-secret-layer";
    dialog.innerHTML = '<div class="umt-secret-backdrop" data-secret-close></div>'
      + '<form class="umt-secret-card" role="dialog" aria-modal="true" aria-labelledby="umtSecretTitle">'
      + '<span class="umt-secret-icon" aria-hidden="true">' + LOCK + "</span>"
      + '<h2 id="umtSecretTitle">Secret games</h2>'
      + "<p>Enter the password to see the other games.</p>"
      + '<input type="password" name="password" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Password" aria-label="Password" required>'
      + '<p class="umt-secret-error" role="alert" hidden></p>'
      + '<div class="umt-secret-actions"><button type="button" class="umt-secret-cancel" data-secret-close>Cancel</button>'
      + '<button type="submit" class="umt-secret-go">Open</button></div>'
      + "</form>";
    document.body.appendChild(dialog);
    const form = dialog.querySelector("form");
    const input = form.querySelector("input");
    const error = form.querySelector(".umt-secret-error");
    const go = form.querySelector(".umt-secret-go");
    setTimeout(() => input.focus(), 30);
    dialog.addEventListener("click", (event) => {
      if (event.target.closest("[data-secret-close]")) closeDialog();
    });
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeDialog();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const password = input.value.trim();
      if (!password) return;
      go.disabled = true;
      error.hidden = true;
      let ok = false;
      try {
        const response = await fetch("/api/secret-games", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password })
        });
        ok = Boolean(response.ok && (await response.json()).ok);
      } catch (e) {
        error.textContent = "Couldn't check the password. Check your connection and try again.";
        error.hidden = false;
        go.disabled = false;
        return;
      }
      if (!ok) {
        error.textContent = "That's not the password.";
        error.hidden = false;
        go.disabled = false;
        input.select();
        form.classList.remove("is-wrong");
        void form.offsetWidth;
        form.classList.add("is-wrong");
        return;
      }
      remember();
      markOpen();
      closeDialog();
      const first = document.getElementById(HIDDEN[0]);
      if (first) first.focus({ preventScroll: true });
    });
  }

  function start() { addButton(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
}());
