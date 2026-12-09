/**
 * SpiVPN owner API — a tiny Cloudflare Worker.
 *
 * It does two jobs:
 *   1. Counts which countries the app is used from (POST /report), so the owner
 *      panel on the site can show them.
 *   2. Holds a per-country allow/block flag (GET/POST /block, GET /blocked) that
 *      the app can read to refuse a blocked country.
 *
 * Storage is one KV namespace bound as SPI_KV. Nothing personal is stored: only
 * a country code and a count. No IPs, no device ids.
 *
 * Deploy:
 *   npm i -g wrangler
 *   wrangler kv namespace create SPI_KV          # copy the id into wrangler.toml
 *   wrangler deploy
 *
 * Set the owner token as a secret so only the owner can read or change flags:
 *   wrangler secret put OWNER_TOKEN
 */

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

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

function ownerOk(request, env) {
  const token = request.headers.get("authorization") || "";
  return !!env.OWNER_TOKEN && token === "Bearer " + env.OWNER_TOKEN;
}

/** A crash report is capped so one runaway report cannot fill the namespace. */
const MAX_CRASH_CHARS = 60_000;
const MAX_CRASHES = 100;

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
      // Keep only the newest few so the namespace cannot grow without bound.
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

    // ---- owner: list countries with counts and flags ----
    if (path === "/countries" && request.method === "GET") {
      if (!ownerOk(request, env)) return cors(json({ ok: false, error: "unauthorized" }, 401));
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

    // ---- owner: the newest crash reports ----
    if (path === "/crashes" && request.method === "GET") {
      if (!ownerOk(request, env)) return cors(json({ ok: false, error: "unauthorized" }, 401));
      const list = await env.SPI_KV.list({ prefix: "crash:" });
      const keys = list.keys.map(k => k.name).sort().reverse().slice(0, 20);
      const out = [];
      for (const k of keys) {
        out.push({ at: parseInt(k.split(":")[1] || "0", 10), text: await env.SPI_KV.get(k) });
      }
      return cors(json({ crashes: out }));
    }

    // ---- owner: allow or block a country ----
    if (path === "/block" && request.method === "POST") {
      if (!ownerOk(request, env)) return cors(json({ ok: false, error: "unauthorized" }, 401));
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
