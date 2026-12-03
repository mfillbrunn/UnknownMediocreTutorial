// server/index.js

const express = require("express");
const path = require("path");
const http = require("http");
const fs = require("fs");
const { Server } = require("socket.io");
const { cleanupDisconnectedPlayers } = require("./core/rooms");
const { createRoom, joinRoom, rooms, cleanupEmptyRooms } = require("./core/rooms");
const registerSocketHandlers = require("./network/socketHandlers");
const { registerMatchmaking } = require("./core/matchmaking");
const { registerSinglePlayer } = require("./single-player");
const { createClient } = require("@supabase/supabase-js");
const { loadWordList } = require("./utils/wordListLoader");
const { applyAction } = require("./core/stateMachine");
const { getDailyConfig } = require("./utils/dailyConfig");
const { buildPublicDailyView } = require("./utils/dailyPublicView");
const { registerBugReportRoutes } = require("./routes/bugReports");
const { registerPlayerInsightRoutes } = require("./routes/playerInsights");
const { registerCuddleRankingRoutes } = require("./routes/cuddleRankings");
const { createStaticAssets } = require("./staticAssets");
// UMT_CUDDLE_CAMPAIGN_THEME_ROUTE_IMPORT START
const { registerCuddleWordThemeRoutes } = require("./cuddle/wordThemes");
const { registerCuddleWordFrequencyRoutes } = require("./cuddle/wordFrequency");
// UMT_CUDDLE_CAMPAIGN_THEME_ROUTE_IMPORT END



const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY // IMPORTANT: service role
);
const powerEngine = require("./powers/powerEngineServer");

// ------------------------------
// Node's default behavior for an uncaught exception (or unhandled promise
// rejection) is to terminate the whole process — which drops every
// connected socket.io connection at once, since it's all one process. A
// single edge case anywhere (an AI move, a power interaction, a malformed
// action) used to look like "the whole game disconnects randomly" for
// every player currently connected. Log instead of crashing so one bad
// request can't take the entire server down.
process.on("uncaughtException", err => {
  console.error("Uncaught exception (server kept running):", err);
});
process.on("unhandledRejection", err => {
  console.error("Unhandled rejection (server kept running):", err);
});

const app = express();
const server = http.createServer(app);

// Load allowed guesses on startup
const { parseWordlist } = require("./game-engine/validation");
let ALLOWED_GUESSES = [];
try {
  const allowedPath = path.join(__dirname, "wordlists", "allowed_guesses_modern.txt");
  const raw = fs.readFileSync(allowedPath, "utf8");
  ALLOWED_GUESSES = parseWordlist(raw);
} catch {
  console.warn("Could not load allowed guesses.");
}
// Load the tagged word list first so it can supply the authoritative secret
// set. This matters for the fallback below: everything that reasons about
// "how many secrets remain" (the setter box, the guesser's Wiretap/Tap Line)
// counts over ALLOWED_SECRETS, so it must be the true secret list — never the
// full guess list, which would inflate every count with non-secret words.
const WORDS = loadWordList();

// Load allowed secrets
let ALLOWED_SECRETS = [];
try {
  const secretPath = path.join(__dirname, "wordlists", "allowed_secrets.txt");
  const raw = fs.readFileSync(secretPath, "utf8");
  ALLOWED_SECRETS = parseWordlist(raw);
} catch {
  console.warn("Could not load allowed secrets. Falling back to the isSecret-tagged words.");
  ALLOWED_SECRETS = WORDS.secrets.map((r) => r.word);
}
// Last-resort guard: never let the secret list collapse into the full guess
// list (which would make every remaining-secrets count include non-secrets).
if (!Array.isArray(ALLOWED_SECRETS) || !ALLOWED_SECRETS.length) {
  ALLOWED_SECRETS = WORDS.secrets.map((r) => r.word);
}
global.ALLOWED_SECRETS = ALLOWED_SECRETS;
// The AI draws its secrets (and its guesser's candidate set) from
// WORDS.secrets, but checkSecret validates against ALLOWED_SECRETS --
// and the tagged list carries ~900 words the secret list doesn't (plurals,
// proper nouns). Every such pick was rejected, leaving the AI stuck on its
// turn until the 4s watchdog happened to roll a legal word. Keep the AI's
// pool to words it is actually allowed to use.
{
  const allowedSecretSet = new Set(ALLOWED_SECRETS);
  const aiSecrets = WORDS.secrets.filter((r) => allowedSecretSet.has(r.word));
  if (aiSecrets.length) WORDS.secrets = aiSecrets;
}
app.get("/api/allowed-secrets", (req, res) => res.json(ALLOWED_SECRETS));

app.get("/api/allowed-guesses", (req, res) => res.json(ALLOWED_GUESSES));

// "Secret games" on the game hub (public/client/secret-games.js): every
// game but Cuddle waits behind a password. It's checked here so it isn't in
// the page's code. Set SECRET_GAMES_PASSWORD to change it.
app.post("/api/secret-games", express.json({ limit: "1kb" }), (req, res) => {
  const expected = String(process.env.SECRET_GAMES_PASSWORD || "TANMAY");
  const given = String((req.body && req.body.password) || "").trim();
  res.json({ ok: given.length > 0 && given === expected });
});
// UMT_CUDDLE_CAMPAIGN_THEME_ROUTE START
app.use("/api/cuddle", express.json({ limit: "8kb" }));
registerCuddleWordThemeRoutes(app, { allowedSecrets: ALLOWED_SECRETS });
registerCuddleWordFrequencyRoutes(app, { allowedSecrets: ALLOWED_SECRETS });
// UMT_CUDDLE_CAMPAIGN_THEME_ROUTE END

// Bug reports post JSON, and nothing else on this server did before, so the
// body parser is scoped to that route rather than applied app-wide.
app.use("/api/bug-report", express.json({ limit: "32kb" }));
registerBugReportRoutes(app, { supabase });

// Play tracking and the post-run "Did you have fun?" form (tables in
// server/sql/player_insights.sql). Run updates may arrive as a sendBeacon
// when the tab closes, which still carries a JSON content type.
app.use(["/api/play-run", "/api/feedback"], express.json({ limit: "16kb" }));
registerPlayerInsightRoutes(app, { supabase });

// Cuddle's rankings (table in server/sql/cuddle_rankings.sql).
app.use("/api/cuddle/score", express.json({ limit: "4kb" }));
registerCuddleRankingRoutes(app, { supabase });

app.get("/api/daily", (req, res) => {
  const today = new Date().toISOString().slice(0, 10); // "YYYY-MM-DD"
  // Recomputed fresh from the date every time -- this route (like every
  // other daily entry point, see lobby.js's ADD_AI/SET_DAILY_POWERS) never
  // trusts anything from the request; there's nothing to trust, since
  // there's no daily-specific input on a GET /api/daily at all.
  const cfg = getDailyConfig(today, ALLOWED_SECRETS, ALLOWED_GUESSES);
  res.json(buildPublicDailyView(cfg));
});
// Scripts, stylesheets and the page go out compressed, and cached for a
// year under content-stamped URLs (server/staticAssets.js); the rest is
// plain express.static.
const staticAssets = createStaticAssets(path.join(__dirname, "..", "public"));
app.use(staticAssets.middleware);
setTimeout(() => staticAssets.warm(), 1000);
app.use(express.static(path.join(__dirname, "..", "public")));
app.get("*", (req, res) => {
  if (!staticAssets.sendIndex(req, res)) res.sendFile(path.join(__dirname, "..", "public", "index.html"));
});

// ------------------------------
const io = new Server(server, {
  path: "/socket.io",
  cors: { origin: "*", methods: ["GET", "POST"] },
  transports: ["polling", "websocket"],
  allowEIO3: true,
  // The single-threaded event loop briefly stalls on heavy synchronous
  // work (notably the AI's secret-selection each turn, which scans the
  // whole word list), and mobile/flaky networks add their own latency.
  // With the default 20s ping timeout, one such hiccup — or a short
  // network blip — is enough for the connection to be declared dead,
  // dropping the player into the "rejoin" modal even though nothing is
  // actually wrong. A more generous timeout rides out those transients;
  // genuinely-gone connections still get cleaned up, just a bit later.
  pingInterval: 25000,
  pingTimeout: 60000,

  connectionStateRecovery: {
    maxDisconnectionDuration:
      60_000,

    skipMiddlewares: false
  }
});

// Attach global engine objects so modules can use them
const context = {
  io,
  supabase,
  powerEngine,
  ALLOWED_GUESSES,
  ALLOWED_SECRETS,
  WORDS,
  applyAction
};
context.endGame = require("./core/phases/gameOver").endGame;
context.transitionAfterGuess = require("./core/transitions/normalTransitions").transitionAfterGuess;
context.transitionAfterSecret = require("./core/transitions/normalTransitions").transitionAfterSecret;
context.maybeRunAI = require("./core/ai/runAI").maybeRunAI;
// ------------------------------
// Load power engine + all plugin powers
// ------------------------------

require("./powers/powers/hideTileServer");
require("./powers/powers/confuseColorsServer");
require("./powers/powers/countOnlyServer");
require("./powers/powers/feedbackLieServer");
require("./powers/powers/forceGuessServer");
require("./powers/powers/blindGuessServer");
require("./powers/powers/revealGreenServer");
require("./powers/powers/freezeSecretServer");
require("./powers/powers/rouletteSecretServer");
require("./powers/powers/suggestGuessServer");
require("./powers/powers/suggestSecretServer");
require("./powers/powers/fakeFeedbackServer");
require("./powers/powers/forceTimerServer");
require("./powers/powers/revealHistoryServer");
require("./powers/powers/firstLetterRevealServer");
require("./powers/powers/blindSpotServer");
require("./powers/powers/stealthGuessServer");
require("./powers/powers/magicModeServer.js");
require("./powers/powers/vowelRefreshServer.js");
require("./powers/powers/nonsenseServer.js");
require("./powers/powers/revealLetterServer.js");
require("./powers/powers/assassinWordServer.js");
require("./powers/powers/betMissServer.js");
require("./powers/powers/revealPenaltyServer.js");
require("./powers/powers/fieldReportServer.js");
require("./powers/powers/letterProbeServer.js");
require("./powers/powers/revealLocationServer.js");
require("./powers/powers/wiretapServer.js");
require("./powers/powers/letterProfileServer.js");
require("./powers/powers/secretThemesServer.js");
require("./powers/powers/alphabetCompassServer.js");
require("./powers/powers/delayedIntelServer.js");
require("./powers/powers/questServer.js");
// Register socket event handlers (create/join room, game actions)
registerSocketHandlers(io, context);
registerMatchmaking(io, context);
registerSinglePlayer(io, context);

// Cleanup stale rooms every 10 minutes
setInterval(() => cleanupEmptyRooms(), 10 * 60 * 1000);
// Cleanup disconnected players after a 30-second grace window (matches the
// client's rejoin-or-leave prompt, which offers to reconnect within the
// same window).
setInterval(() => cleanupDisconnectedPlayers(io, 60_000), 5_000);

// AI turn watchdog: maybeRunAI's own try/catch (runAI.js) already stops a
// single bad AI move from crashing the server, but a move that throws
// still just gets logged and abandoned -- nothing else was retriggering
// it, so any AI action that fails once left the game stuck on the AI's
// turn forever (an "AI never moves again" freeze with no server crash to
// explain it). maybeRunAI is safe to call unconditionally on every tick:
// it no-ops immediately whenever there's genuinely nothing to do (already
// mid-move via AI_PENDING, not actually the AI's turn, or game over) --
// see runAI.js. Retrying here gives every AI move a fresh attempt (with
// fresh randomness) every few seconds until it lands, instead of one
// silent, unrecoverable failure.
setInterval(() => {
  for (const [roomId, room] of Object.entries(rooms)) {
    if (!room || room.status !== "alive" || room.state?.gameOver) continue;
    try {
      context.maybeRunAI(room, roomId, context);
    } catch (err) {
      console.error("AI watchdog crashed for room", roomId, err);
    }
  }
}, 4_000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log("Vowel Play server running on", PORT));
