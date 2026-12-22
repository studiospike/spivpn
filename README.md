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
- APK:   https://github.com/studiospike/spivpn/releases/latest/download/spivpn-universal.apk

The public page lives in `studiospike/spivpn`. The app's source lives in a
separate **private** repo, `studiospike/spivpn-source`. The owner panel is a
secret, unlinked page (`owner.html`) reached by authenticator code; it is not
listed here on purpose.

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

The page repo is public (`studiospike/spivpn`); the app's source lives in a
**separate private** repo (`studiospike/spivpn-source`). Pages is set to deploy
from `main` / root.

To update: edit `index.html`, commit, push. GitHub rebuilds the page.

## Current release

- Tag: `v1.0.2` — SpiVPN 1.0.2 (`versionName 1.0.2`, `versionCode 2000201`)
- Asset: `spivpn-universal.apk`, 104,109,950 bytes
- SHA-256: `01eafd6dc77cdc4df2282a2d32064b77fcb797d5810e7db0733b0670ff97b4f8`
- The page and the in-app updater both follow `/releases/latest`, so a newer
  release with a higher `versionName` reaches old installs as an in-app update
  prompt without touching the page's download link.

## Updating the APK

The app is **64-bit ARM only** (`arm64-v8a`), and a release carries one asset,
named exactly `spivpn-universal.apk` so every published link keeps resolving.

To ship an update, bump `versionName` / `versionCode` in `spivpn_paper/app/build.gradle`,
publish a **non-draft, non-prerelease** release on `studiospike/spivpn` with a higher tag
(e.g. `v1.0.2`) and mark it as the latest release; the app's `UpdateChecker` compares
that tag with the installed `versionName` and shows the in-app update prompt on older
installs. Upload the built APK to that release:

```powershell
$tok = "…"   # a GitHub token with repo scope
$rel = (Invoke-RestMethod -Headers @{Authorization="Bearer $tok"} `
  -Uri "https://api.github.com/repos/studiospike/spivpn/releases/tags/v1.0.2")
Invoke-RestMethod -Headers @{Authorization="Bearer $tok"; "Content-Type"="application/vnd.android.package-archive"} `
  -Method Post -InFile path\to\spivpn-1.0.2-universal-release.apk `
  -Uri "https://uploads.github.com/repos/studiospike/spivpn/releases/$($rel.id)/assets?name=spivpn-universal.apk"
```

## The owner API

Endpoints:

- `POST /report {cc}` — the app reports its country. Returns `{blocked}`.
- `POST /crash {text}` — the app uploads one crash report.
- `POST /visit` — one page view, counted once per load (no IP, no id).
- `GET  /blocked` — the list of blocked country codes.
- `POST /auth {code|token}` — exchange a 6-digit authenticator code (or the owner token) for a 12-hour session.
- `GET  /countries` — counts and flags. **Needs** `Authorization: Bearer <session-or-token>`.
- `GET  /crashes` — the newest crash reports. Same token.
- `GET  /stats` — total downloads (from the GitHub releases) and page views. Same token.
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
