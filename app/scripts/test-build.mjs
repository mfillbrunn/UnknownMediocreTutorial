// The test build opens the test site instead of playunstruck.com (run before "cap sync"), and lets
// scripts/check-android.mjs look inside (also into the shrunken store build).
import fs from "node:fs";
const TEST = "https://play-staging.unstruck.workers.dev";
const config = JSON.parse(fs.readFileSync("capacitor.config.json", "utf8"));
config.server.url = TEST;
config.android = { ...config.android, webContentsDebuggingEnabled: true };
fs.writeFileSync("capacitor.config.json", JSON.stringify(config, null, 2));
fs.writeFileSync("www/index.html", fs.readFileSync("www/index.html", "utf8").replace('"https://playunstruck.com/"', `"${TEST}/"`));
