/**
 * SpiVPN owner API — a tiny Cloudflare Worker.
 *
 * Jobs:
 *   1. Counts which countries the app is used from (POST /report).
 *   2. Holds a per-country allow/block flag (GET /blocked, POST /block).
 *   3. Stores crash reports (POST /crash).
 *   4. Guards the owner endpoints with either a long owner token or a rotating
 *      authenticator code (TOTP), which then yields a short-lived session.
 *
 * Storage is one KV namespace bound as SPI_KV. Nothing personal is stored: a
 * country code, a count, and crash text. No IPs, no device ids.
 *
 * Secrets (set with `wrangler secret put`):
 *   OWNER_TOKEN  — the long static token (fallback / recovery).
 *   TOTP_SECRET  — base32 secret shared with the owner's authenticator app.
 */

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
const MAX_CRASH_CHARS = 60_000;
const MAX_CRASHES = 100;
const AUTH_MAX_TRIES = 12;
const AUTH_WINDOW_S = 10 * 60;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function cors(resp) {
  const h = new Headers(resp.headers);
  h.set("access-control-allow-origin", "*");
  h.set("access-control-allow-headers", "content-type,authorization");
  h.set("access-control-allow-methods", "GET,POST,OPTIONS");
  return new Response(resp.body, { status: resp.status, headers: h });
}

/* ---- TOTP (RFC 6238, 6 digits, 30 s, SHA-1) ---- */

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Decode(input) {
  const s = String(input).toUpperCase().replace(/=+$/, "").replace(/\s+/g, "");
  let bits = 0, value = 0;
  const out = [];
  for (const ch of s) {
    const idx = B32.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) { bits -= 8; out.push((value >>> bits) & 0xff); }
  }
  return new Uint8Array(out);
}

async function hmacSha1(keyBytes, msgBytes) {
  const key = await crypto.subtle.importKey(
    "raw", keyBytes, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, msgBytes);
  return new Uint8Array(sig);
}

async function hotp(keyBytes, counter) {
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  // counter is small; write big-endian into the low 32 bits.
  view.setUint32(0, Math.floor(counter / 0x100000000));
  view.setUint32(4, counter >>> 0);
  const mac = await hmacSha1(keyBytes, new Uint8Array(buf));
  const offset = mac[mac.length - 1] & 0x0f;
  const code = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) |
    (mac[offset + 2] << 8) | mac[offset + 3];
  return String(code % 1_000_000).padStart(6, "0");
}

/** True when [code] matches now, one step before, or one step after. */
async function verifyTotp(secretB32, code) {
  if (!/^\d{6}$/.test(String(code || ""))) return false;
  const key = base32Decode(secretB32);
  const step = Math.floor(Date.now() / 1000 / 30);
  for (let i = -1; i <= 1; i++) {
    if (await hotp(key, step + i) === code) return true;
  }
  return false;
}

/* ---- sessions ---- */

function randomToken() {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return [...b].map(x => x.toString(16).padStart(2, "0")).join("");
}

async function isAuthorized(request, env) {
  const auth = request.headers.get("authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "").trim();
  if (!token) return false;
  if (env.OWNER_TOKEN && token === env.OWNER_TOKEN) return true;
  const hit = await env.SPI_KV.get("sess:" + token);
  return !!hit;
}

/* ---- rate limit for the code endpoint ---- */

async function tooManyTries(env, ip) {
  const key = "auth:" + ip;
  const n = parseInt((await env.SPI_KV.get(key)) || "0", 10);
  if (n >= AUTH_MAX_TRIES) return true;
  await env.SPI_KV.put(key, String(n + 1), { expirationTtl: AUTH_WINDOW_S });
  return false;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return cors(new Response(null, { status: 204 }));
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    // ---- the app reports the country it is running from ----
    if (path === "/report" && request.method === "POST") {
      let cc = "";
      try { cc = String((await request.json()).cc || "").toUpperCase().slice(0, 2); } catch (_) {}
      if (!/^[A-Z]{2}$/.test(cc)) return cors(json({ ok: false, error: "bad country" }, 400));
      const key = "count:" + cc;
      const n = parseInt((await env.SPI_KV.get(key)) || "0", 10) + 1;
      await env.SPI_KV.put(key, String(n));
      await env.SPI_KV.put("seen:" + cc, "1");
      const blocked = (await env.SPI_KV.get("block:" + cc)) === "1";
      return cors(json({ ok: true, blocked }));
    }

    // ---- the app sends a crash report (text only; nothing from traffic) ----
    if (path === "/crash" && request.method === "POST") {
      let text = "";
      try { text = String((await request.json()).text || ""); } catch (_) {}
      if (!text) return cors(json({ ok: false, error: "empty" }, 400));
      text = text.slice(0, MAX_CRASH_CHARS);
      const ts = Date.now();
      await env.SPI_KV.put("crash:" + ts, text);
      const all = await env.SPI_KV.list({ prefix: "crash:" });
      const keys = all.keys.map(k => k.name).sort();
      for (const k of keys.slice(0, Math.max(0, keys.length - MAX_CRASHES))) {
        await env.SPI_KV.delete(k);
      }
      return cors(json({ ok: true }));
    }

    // ---- what the app should refuse ----
    if (path === "/blocked" && request.method === "GET") {
      const list = await env.SPI_KV.list({ prefix: "block:" });
      const blocked = list.keys.filter(k => (k.name.split(":")[1] || "").length === 2)
        .map(k => k.name.split(":")[1]);
      return cors(json({ blocked }));
    }

    // ---- a page view, counted once per load (no IP, no id) ----
    if (path === "/visit" && request.method === "POST") {
      const day = new Date().toISOString().slice(0, 10);
      const total = parseInt((await env.SPI_KV.get("views:total")) || "0", 10) + 1;
      const today = parseInt((await env.SPI_KV.get("views:" + day)) || "0", 10) + 1;
      await env.SPI_KV.put("views:total", String(total));
      await env.SPI_KV.put("views:" + day, String(today));
      return cors(json({ ok: true }));
    }

    // ---- owner: exchange an authenticator code (or the token) for a session ----
    if (path === "/auth" && request.method === "POST") {
      const ip = request.headers.get("cf-connecting-ip") || "0";
      if (await tooManyTries(env, ip)) {
        return cors(json({ ok: false, error: "too many tries" }, 429));
      }
      let body = {};
      try { body = await request.json(); } catch (_) {}
      const code = String(body.code || "").trim();
      let ok = false;
      if (body.token && env.OWNER_TOKEN && body.token === env.OWNER_TOKEN) ok = true;
      else if (env.TOTP_SECRET && await verifyTotp(env.TOTP_SECRET, code)) ok = true;
      if (!ok) return cors(json({ ok: false, error: "invalid" }, 401));
      const session = randomToken();
      await env.SPI_KV.put("sess:" + session, "1", { expirationTtl: Math.floor(SESSION_TTL_MS / 1000) });
      return cors(json({ ok: true, session, expiresIn: SESSION_TTL_MS }));
    }

    // Everything below is owner-only.
    if (path === "/countries" && request.method === "GET") {
      if (!await isAuthorized(request, env)) return cors(json({ ok: false, error: "unauthorized" }, 401));
      const counts = await env.SPI_KV.list({ prefix: "count:" });
      const out = [];
      for (const k of counts.keys) {
        const cc = k.name.split(":")[1];
        const count = parseInt((await env.SPI_KV.get(k.name)) || "0", 10);
        const blocked = (await env.SPI_KV.get("block:" + cc)) === "1";
        out.push({ cc, name: cc, count, blocked });
      }
      return cors(json({ countries: out }));
    }

    if (path === "/crashes" && request.method === "GET") {
      if (!await isAuthorized(request, env)) return cors(json({ ok: false, error: "unauthorized" }, 401));
      const list = await env.SPI_KV.list({ prefix: "crash:" });
      const keys = list.keys.map(k => k.name).sort().reverse().slice(0, 20);
      const out = [];
      for (const k of keys) {
        out.push({ at: parseInt(k.split(":")[1] || "0", 10), text: await env.SPI_KV.get(k) });
      }
      return cors(json({ crashes: out }));
    }

    // ---- owner: downloads (from GitHub releases) and page views (from /visit) ----
    if (path === "/stats" && request.method === "GET") {
      if (!await isAuthorized(request, env)) return cors(json({ ok: false, error: "unauthorized" }, 401));
      const views = parseInt((await env.SPI_KV.get("views:total")) || "0", 10);
      const today = new Date().toISOString().slice(0, 10);
      const viewsToday = parseInt((await env.SPI_KV.get("views:" + today)) || "0", 10);
      let downloads = 0;
      const assets = [];
      try {
        const headers = { "user-agent": "spivpn-owner", accept: "application/vnd.github+json" };
        if (env.GITHUB_TOKEN) headers.authorization = "Bearer " + env.GITHUB_TOKEN;
        const r = await fetch("https://api.github.com/repos/studiospike/spivpn/releases", { headers });
        if (r.ok) {
          const releases = await r.json();
          for (const rel of releases) {
            for (const a of (rel.assets || [])) {
              downloads += a.download_count || 0;
              assets.push({ name: a.name, count: a.download_count || 0 });
            }
          }
        }
      } catch (_) {}
      return cors(json({ views, viewsToday, downloads, assets }));
    }

    if (path === "/block" && request.method === "POST") {
      if (!await isAuthorized(request, env)) return cors(json({ ok: false, error: "unauthorized" }, 401));
      let body = {};
      try { body = await request.json(); } catch (_) {}
      const cc = String(body.cc || "").toUpperCase().slice(0, 2);
      if (!/^[A-Z]{2}$/.test(cc)) return cors(json({ ok: false, error: "bad country" }, 400));
      await env.SPI_KV.put("block:" + cc, body.blocked ? "1" : "0");
      return cors(json({ ok: true, cc, blocked: !!body.blocked }));
    }

    return cors(json({ ok: true, service: "spivpn-owner" }));
  },
};
