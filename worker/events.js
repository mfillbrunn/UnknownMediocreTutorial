// The weekly events from ROTATION_FROM on: they take turns, a new one every Monday, each
// with its own count (the same list is in public/client/daily-pick.js; change both).
export const ROTATION_FROM = "2026-12-28";
const ROTATION = ["survival", "tourney", "climb", "neg"];
const WEEK_MS = 604800000;
export const rotationOf = week => (week >= ROTATION_FROM ? ROTATION[Math.round((Date.parse(week) - Date.parse(ROTATION_FROM)) / WEEK_MS) % ROTATION.length] : "");
// A tournament week (its Monday) -> its number: the first was the week of Dec 14.
export const TOURNEY_WEEKS = { "2026-12-14": 1 };
for (let k = 0, n = 2; k < 260; k++) {
  const week = new Date(Date.parse(ROTATION_FROM) + k * WEEK_MS).toISOString().slice(0, 10);
  if (rotationOf(week) === "tourney") TOURNEY_WEEKS[week] = n++;
}
