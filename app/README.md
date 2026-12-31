# The Unstruck app

The website in an app (Capacitor 9), for Android and iPhone. It opens
playunstruck.com, so everything in the game is the site's own code and updates
with the site; no new app version is needed for that. What the app adds:

- a daily reminder scheduled on the phone itself (no browser notification settings)
- the phone's own haptics and share sheet
- an "offline" screen with Try again (www/index.html)
- "Bring your streak" on the welcome card (the code from the website's Settings)

The game notices it's inside the app (`IN_APP` in public/client/daily-pick.js).

- Android: `android/`, built and opened on an emulator by .github/workflows/android-app.yml.
- iPhone: `ios/`, built and opened on a simulated iPhone by .github/workflows/ios-app.yml.
- Each run makes a test build that opens the test site (scripts/test-build.mjs), and the
  app that opens playunstruck.com, ready to be signed for the stores ("Artifacts" on the run's page).
- Icon: icon-1024.png (the store listings use it too).
- Working on it needs Node 24; the iPhone project needs Xcode 27.

## To publish
- Android: a Google Play developer account and an upload key; then `./gradlew bundleRelease`.
- iPhone: an Apple Developer account; then archive with that team's signing.
- Then put both store links into `APP_LINKS` in daily-pick.js.
