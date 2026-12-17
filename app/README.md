# The Unstruck app

The website in an app (Capacitor), for Android and iPhone. It opens
playunstruck.com, so everything in the game is the site's own code; what the
app adds is a daily reminder scheduled on the phone itself (Local
Notifications), so no browser notification settings are involved. The game
notices it's inside the app (`IN_APP` in public/client/daily-pick.js) and
offers that reminder after a game.

- Android: `android/` (built by GitHub Actions: .github/workflows/android-app.yml;
  the test build opens the test site).
- iPhone: to be added on a Mac (`npx cap add ios`).
- Icon: icon-1024.png (the store listing uses it too).
