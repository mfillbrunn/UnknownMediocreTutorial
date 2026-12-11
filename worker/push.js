// Daily reminder as a phone notification (Web Push), next to the email one.
// The push carries no data (so nothing to encrypt): the service worker
// (sw.js) shows "Unstruck #N is ready" itself. Each push is signed with a
// VAPID key the Durable Object makes once and keeps (no secret to set up).

const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const utf8 = s => new TextEncoder().encode(s);

// A new P-256 key pair: the private key as JWK (kept), the public key raw (shared).
export async function makeVapid() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const pub = b64u(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { jwk, pub };
}

// The VAPID header for one push service (its origin is the token's audience).
async function vapidAuth(endpoint, vapid) {
  const aud = new URL(endpoint).origin;
  const head = b64u(utf8(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64u(utf8(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "mailto:hello@playunstruck.com" })));
  const key = await crypto.subtle.importKey("jwk", vapid.jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8(`${head}.${body}`));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${vapid.pub}`;
}

// Only the browsers' own push services (never any other address).
export const endpointOk = e => {
  try {
    const u = new URL(e);
    return u.protocol === "https:" && e.length < 1000 && /(^|\.)(googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/.test(u.hostname);
  } catch (err) { return false; }
};

// Send one empty push. Returns { ok } or { gone } (the browser dropped it) or { error }.
export async function sendPush(endpoint, vapid) {
  const res = await fetch(endpoint, {
    signal: AbortSignal.timeout(10000), // a push service that hangs doesn't hold up the rest
    method: "POST",
    headers: { Authorization: await vapidAuth(endpoint, vapid), TTL: String(12 * 3600), Urgency: "high", "Content-Length": "0" }
  });
  if (res.status === 404 || res.status === 410) return { gone: true };
  if (!res.ok) return { error: `push ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}` };
  return { ok: true };
}
