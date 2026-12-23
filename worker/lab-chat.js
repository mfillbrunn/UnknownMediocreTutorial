// worker/lab-chat.js: the test lab's feedback chat (test site only). The owner
// types on the lab page; each message carries what was on screen. Claude reads
// and answers through the same address. Both need the private code: only its
// SHA-256 is kept here, so this file gives nothing away.
const KEY_HASH = "251c2474ce66530aceb0a2ecf353e0782080289884b2d999a59f220d4ecaa375";
const KEEP = 300; // messages kept
const CTX_KEEP = 40; // the newest ones keep their screen copy

async function keyOk(request) {
  const key = request.headers.get("X-Lab-Key") || "";
  if (key.length !== 26) return false;
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)))].map(b => b.toString(16).padStart(2, "0")).join("");
  return hash === KEY_HASH;
}

// GET ?after=id: the messages since then. GET ?ctx=id: what was on screen with one.
// POST { text, ctx }: a new message.
export async function labChatApi(request, url, stub, json) {
  if (!/staging/.test(url.hostname)) return json({ error: "Not found." }, 404);
  if (!(await keyOk(request))) return json({ error: "Wrong code." }, 401);
  const claude = request.headers.get("X-Lab-Who") === "claude";
  if (request.method === "GET") {
    if (url.searchParams.has("ctx")) return json(await stub.labChatCtx(Number(url.searchParams.get("ctx")) || 0));
    return json(await stub.labChatList(Number(url.searchParams.get("after")) || 0, claude));
  }
  if (request.method !== "POST") return json({ error: "Not found." }, 404);
  const raw = await request.text();
  if (raw.length > 700000) return json({ error: "Too big." }, 413);
  let body = null;
  try { body = JSON.parse(raw); } catch (e) { /* answered below */ }
  const text = typeof body?.text === "string" ? body.text.trim().slice(0, 4000) : "";
  if (!text) return json({ error: "Empty message." }, 400);
  return json(await stub.labChatAdd(claude ? "claude" : "you", text, claude || !body.ctx ? "" : JSON.stringify(body.ctx)));
}

export class LabChat {
  constructor(sql) {
    this.sql = sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS labchat (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, who TEXT NOT NULL, text TEXT NOT NULL, ctx TEXT NOT NULL DEFAULT '')`);
  }
  add(who, text, ctx) {
    this.sql.exec(`INSERT INTO labchat (at, who, text, ctx) VALUES (?, ?, ?, ?)`, Date.now(), who, text, ctx);
    const id = this.sql.exec(`SELECT MAX(id) AS id FROM labchat`).one().id;
    this.sql.exec(`DELETE FROM labchat WHERE id <= ?`, id - KEEP);
    this.sql.exec(`UPDATE labchat SET ctx = '' WHERE id <= ? AND ctx != ''`, id - CTX_KEEP);
    return { ok: true, id };
  }
  list(after, claude) {
    const meta = k => Number(this.sql.exec(`SELECT v FROM meta WHERE k = ?`, k).toArray()[0]?.v || 0);
    const set = (k, v) => this.sql.exec(`INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, k, String(v));
    const list = this.sql.exec(`SELECT id, at, who, text, ctx != '' AS hasCtx FROM labchat WHERE id > ? ORDER BY id DESC LIMIT 100`, after).toArray().reverse();
    let seen = meta("labchat-seen"), heard = meta("labchat-heard");
    if (claude) {
      // (Written once a minute at most, so listening costs next to nothing.)
      if (Date.now() - heard > 60000) set("labchat-heard", heard = Date.now());
      const last = list[list.length - 1]?.id || 0;
      if (last > seen) set("labchat-seen", seen = last);
    }
    return { list, seen, listening: Date.now() - heard < 150000 };
  }
  ctx(id) {
    const r = this.sql.exec(`SELECT ctx FROM labchat WHERE id = ?`, id).toArray()[0];
    return { ctx: r?.ctx ? JSON.parse(r.ctx) : null };
  }
}
