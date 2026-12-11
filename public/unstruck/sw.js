// Unstruck's service worker. It does one thing: show the daily reminder
// notification (pushes come with no data, see worker/push.js) and open the
// game when it's tapped. It doesn't cache or touch any page requests.

const LAUNCH = Date.UTC(2026, 10, 7); // puzzle #1, a New York day

function puzzleNumber() {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return Math.round((Date.parse(day) - LAUNCH) / 86400000) + 1;
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

self.addEventListener("push", event => {
  event.waitUntil(self.registration.showNotification(`Unstruck #${puzzleNumber()} is ready`, {
    body: "Three new grids are waiting.",
    icon: "/icon-192.png",
    badge: "/badge-96.png", // the small status-bar icon: one color, transparent
    tag: "unstruck-daily",
    renotify: true, // yesterday's still in the tray: this one still rings
    data: { url: "/?ref=push&utm_source=push" }
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const url = event.notification.data?.url || "/";
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of open) if ("focus" in c) return c.focus();
    return self.clients.openWindow(url);
  })());
});
