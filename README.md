# Pocket Cricket Broadcast Studio — Web (PWA)

A Progressive Web App: you can score cricket ball by ball, put broadcast graphics into the live
video, stream to Facebook Live, and pair a second phone for scoring. It installs like an app on Android, iOS,
Windows, macOS and Linux, and scoring works offline.

This is the complete application.

Performance/stability overhaul: [audit and original architecture](docs/STABILITY_AUDIT.md), [implementation, measurements and deployment report](docs/STABILITY_REPORT.md), and [raw performance evidence](docs/performance/). New scoring journals and durable command receipts preserve updates across reconnects and refreshes; update both phones between broadcasts.

**Players are optional.** A team saved without players (or with "Score only" switched on in the match wizard) plays
as a score-only side. The app picks who bats and bowls for it, and the broadcast shows only the team names and the
score. When players are added, the striker, non-striker, bowler and player cards are shown as usual. Teams, players
and a match's details (title, venue, officials, team names and colours, player names) can be edited at any time:
use ✎ on the team and player lists, *Edit* in the match wizard, and *✎ Edit* on the match screen.

```
Pocket-Cricket-Broadcast-Studio/
  client/   React + TypeScript PWA: scoring engine, graphics, camera studio, IndexedDB, EN/UR
  server/   Node.js gateway: serves the PWA over HTTPS, browser video → RTMPS (ffmpeg), two-phone relay
  scripts/  dev runner, browser smoke test, string converter, packaging
  docs/     installation, deployment, API, data schema, migration checklist, test report, screenshots
```

## Why there is a gateway

Browsers cannot open RTMP/RTMPS connections or accept connections from another phone. The small gateway
in `server/` does these two jobs:

1. **Streaming.** The camera phone composites the camera and graphics on a canvas, encodes the canvas with
   MediaRecorder and sends the chunks over a secure WebSocket. The gateway turns them into H.264/AAC
   with ffmpeg and publishes over RTMPS with its own RTMP client. The app shows **LIVE** only after the RTMP
   server has accepted the publish.
2. **Two-phone scoring.** The gateway forwards the phones' end-to-end authenticated (HMAC) frames. It never
   sees the pairing secret and cannot forge commands.

You can run the gateway on a laptop on the ground's Wi-Fi or hotspot. Scoring with two phones then needs no
internet at all. Streaming to Facebook needs internet only on the gateway. You can also run it on any cloud
server (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)).

Single-phone scoring, graphics, local recording and exports need no gateway at all.

## Quick start

```bash
npm install
npm run build
npm start                    # https://localhost:8443  (self-signed certificate on first run)
```

Open the printed **Network** address on the phones and accept the certificate warning once. Then choose
**Add to Home screen / Install**. Full guide: [docs/INSTALLATION.md](docs/INSTALLATION.md).

Development (hot reload): `npm run dev` starts the Vite dev server, which proxies `/api` and `/ws` to the gateway.

## Tests

```bash
npm run typecheck            # client + server
npm test                     # 76 client + 22 server tests (real ffmpeg RTMP/RTMPS, relay, ingest)
npm run test:smoke           # real headless Chrome, fake camera: full app flow incl. GO LIVE to a local RTMP server
```

See [docs/TEST_REPORT.md](docs/TEST_REPORT.md), including what could **not** be tested here.

## Documentation

Broadcast redesign: [research and design](docs/BROADCAST_REDESIGN.md), [feature preservation](docs/FEATURE_PRESERVATION.md), [validation](docs/REDESIGN_VALIDATION.md), and [visual review gallery](docs/screenshots/index.html). The original Pocket Broadcast theme is available alongside the eight existing themes. Local history graphics describe only completed matches saved on this device.

| Document | Contents |
|---|---|
| [INSTALLATION.md](docs/INSTALLATION.md) | Install, first match, two phones, Facebook setup |
| [DEPLOYMENT.md](docs/DEPLOYMENT.md) | Laptop at the ground, cloud server, reverse proxy, Docker, hardening |
| [API.md](docs/API.md) | HTTP + WebSocket protocols of the gateway |
| [SCHEMA.md](docs/SCHEMA.md) | IndexedDB schema, Room → IndexedDB mapping, backup format, migration from the Android app |
| [MIGRATION_CHECKLIST.md](docs/MIGRATION_CHECKLIST.md) | Every Android feature and its web equivalent |
| [TEST_REPORT.md](docs/TEST_REPORT.md) | What was tested, results, and known limits |
| [`.env.example`](.env.example) | All gateway settings |

## Security summary

- The app never asks for a Facebook password. You paste only the Live Producer **stream key**.
- The stream key is encrypted with AES-256-GCM. The key for that encryption is a **non-extractable**
  WebCrypto key kept in IndexedDB.
- The stream key is never put in localStorage, backups, URLs, logs or the scorer phone. The gateway masks it
  in all logs.
- There are no secrets in the frontend bundle and no hard-coded credentials. `ACCESS_CODE` protects a public
  gateway, and `ALLOWED_RTMP_HOSTS` limits where it may stream.
- Pairing is a one-time QR or code. The secret sits in the URL fragment, so it never reaches a server, and it
  is removed from the address bar after use. Frames are HMAC-authenticated with replay protection, and
  commands apply exactly once.
- Strict Content-Security-Policy, HSTS, no-referrer, frame-ancestors none, rate limits and origin checks are
  enabled.

Licence: MIT (see `../LICENSE`). The gateway uses an ffmpeg binary (GPL) from `ffmpeg-static`; see the
in-app Licences screen.
