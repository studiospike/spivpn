# SpiVPN — landing page & owner API

This folder holds the public site and the small owner API. Nothing here is part
of the Android app's build; it is deployed on its own.

## What is here

- `index.html` — the download/landing page. Paper theme, motion graphics, an
  English/Persian switch, the donate section (TON wallet + support page), and
  the owner panel.
- `worker/worker.js` — a Cloudflare Worker that counts countries and holds the
  per-country allow/block flag the owner panel edits.

## Publish the page on GitHub Pages

1. Create a repository for the page (this one can be **public** — it holds no
   app code).
2. Put `index.html` (and this `README.md`, and a `.nojekyll` file) at the root.
3. Push, then in **Settings → Pages** choose **Deploy from a branch → main /
   (root)**.
4. Open the address GitHub gives you.

The app's own source stays in a **separate, private** repository (or is not
published at all), so nobody gets the code from the page.

### Point the page at your APK

In `index.html`, set `APK_URL` to your release asset, for example:

```js
const APK_URL = "https://github.com/<you>/<repo>/releases/latest/download/spivpn.apk";
```

Upload the APK as a **release asset** (GitHub → Releases → New release →
attach the file). That keeps the source private while the file is downloadable.

## Deploy the owner API

```bash
npm i -g wrangler
wrangler kv namespace create SPI_KV      # copy the id into wrangler.toml
wrangler secret put OWNER_TOKEN          # a long random string
wrangler deploy
```

Then in `index.html` set:

```js
const SPI_API = "https://spivpn-owner.<you>.workers.dev";
```

The panel then shows live countries and its switches write through to the API.

## Endpoints

- `POST /report {cc}` — the app reports its country. Returns `{blocked}`.
- `GET  /blocked` — the list of blocked country codes.
- `GET  /countries` — counts and flags (owner panel).
- `POST /block {cc, blocked}` — needs `Authorization: Bearer <OWNER_TOKEN>`.

## Privacy

Only a two-letter country code and a count are stored. No IP addresses, no
device identifiers, no traffic.
