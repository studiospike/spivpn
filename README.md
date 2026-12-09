# SpiVPN — landing page & owner API

This folder holds the public site and the small owner API. Nothing here is part
of the Android app's build; it is deployed on its own.

## What is here

- `index.html` — the download/landing page. Paper theme, motion graphics, an
  English/Persian switch, the donate section (TON wallet + support page), and
  the owner panel.
- `worker/worker.js` — the Cloudflare Worker that counts countries, holds the
  per-country allow/block flag, and stores crash reports.
- `worker/wrangler.toml` — the Worker's config (account id + KV binding).

## Live addresses

- Page:  https://studiospike.github.io/spivpn/
- API:   https://spivpn-owner.ciomid1097.workers.dev
- APK:   https://github.com/studiospike/spivpn/releases/latest/download/spivpn.apk
- Owner: https://studiospike.github.io/spivpn/owner.html  ← **unlinked secret page**

The public page lives in `studiospike/spivpn`. The app's source lives in a
separate **private** repo, `studiospike/spivpn-source`.

The owner panel is **not** on the public page. It is a separate, unlinked page
(`owner.html`) that shows nothing until the owner proves they are the owner, in
one of two ways:

- a **6-digit code** from an authenticator app (TOTP), or
- the long **owner token** (fallback/recovery).

Neither the TOTP secret nor the token is in this repo. They live in
`worker/.totp-secret.txt` and `worker/.owner-token.txt` locally (git-ignored) and
as the `TOTP_SECRET` and `OWNER_TOKEN` secrets on the Worker. A valid code is
exchanged for a 12-hour session; the session — not the secret — is what the page
stores.

### Add the code to an authenticator app (once)

Open Google Authenticator / Authy / Aegis → *Enter a setup key*:

- Name: `SpiVPN Owner`
- Key: the value in `worker/.totp-secret.txt`
- Type: Time-based

Or scan this URI:

```
otpauth://totp/SpiVPN%20Owner?secret=<TOTP_SECRET>&issuer=SpiVPN&digits=6&period=30
```

## Publishing the page

The page repo is public; the app's source lives in a **separate private** repo
(`studiospike/spivpn`). Pages is set to deploy from `main` / root.

To update: edit `index.html`, commit, push. GitHub rebuilds the page.

## Updating the APK

Upload the built APK as a release asset on `spivpn-site`:

```powershell
$tok = "…"   # a GitHub token with repo scope
$rel = (Invoke-RestMethod -Headers @{Authorization="Bearer $tok"} `
  -Uri "https://api.github.com/repos/studiospike/spivpn-site/releases/tags/v1.0.0")
Invoke-RestMethod -Headers @{Authorization="Bearer $tok"; "Content-Type"="application/vnd.android.package-archive"} `
  -Method Post -InFile path\to\spivpn-1.0.0-arm64-v8a-release.apk `
  -Uri "https://uploads.github.com/repos/studiospike/spivpn-site/releases/$($rel.id)/assets?name=spivpn.apk"
```

## The owner API

Endpoints:

- `POST /report {cc}` — the app reports its country. Returns `{blocked}`.
- `POST /crash {text}` — the app uploads one crash report.
- `GET  /blocked` — the list of blocked country codes.
- `GET  /countries` — counts and flags. **Needs** `Authorization: Bearer <OWNER_TOKEN>`.
- `GET  /crashes` — the newest crash reports. Same token.
- `POST /block {cc, blocked}` — allow or block a country. Same token.

Redeploy after changing `worker.js`:

```powershell
$env:CLOUDFLARE_API_TOKEN = "…"
$env:CLOUDFLARE_ACCOUNT_ID = "a1d08075a12fa66d94d670e4a070eb08"
node <wrangler> deploy      # from site/worker
```

## Privacy

Only a two-letter country code and a count are stored for countries. A crash
report holds the stack and the device model — never a config or any traffic.
