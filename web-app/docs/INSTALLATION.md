# Installation and first use

## 1. Requirements

| What | Needed for |
|---|---|
| A computer or server with **Node.js 20.10+** (tested with Node 24) | Running the gateway: hosts the app, streams to Facebook, links the two phones |
| A phone or tablet with a current **Chrome / Edge / Samsung Internet** (Android) or **Safari 16.4+** (iPhone) | Camera phone and scorer phone |
| Internet on the gateway | Only for streaming to Facebook. Scoring and two-phone pairing work on a local network without internet. |

ffmpeg comes with the gateway (the `ffmpeg-static` package). Set `FFMPEG_PATH` to use your own.

## 2. Install the gateway and app

```bash
cd web-app
npm install          # also downloads ffmpeg (install script approved in package.json → allowScripts)
npm run build        # builds the PWA (client/dist) and the gateway (server/dist)
cp .env.example .env # optional: edit settings (access code, allowed hosts …)
npm start
```

You will see something like:

```
  Pocket Cricket Broadcast Studio gateway
  Local:   https://localhost:8443/
  Network: https://192.168.1.3:8443/
```

> If `npm install` says that install scripts are pending (newer npm versions), run
> `npm approve-scripts ffmpeg-static` and `npm install` again. Alternatively, install ffmpeg yourself and
> set `FFMPEG_PATH`.

### HTTPS

Phones only allow the camera on **https** pages, so the gateway serves HTTPS:

- By default it creates a **self-signed certificate** on first start and keeps it in `server/data`. Each phone
  shows a warning once: tap **Advanced → Proceed**. The certificate fingerprint is printed in the log, so you
  can compare it.
- For a public server, use a real certificate (`HTTPS_MODE=files`, `TLS_CERT_FILE`, `TLS_KEY_FILE`) or a
  reverse proxy. See [DEPLOYMENT.md](DEPLOYMENT.md).

## 3. Install the app on the phones

1. Connect the phone to the same Wi-Fi or hotspot as the gateway, then open the **Network** address.
2. Accept the certificate (self-signed mode only).
3. **Install:**
   - Android Chrome: menu **⋮ → Install app** (or the **Install app** banner).
   - iPhone Safari: **Share → Add to Home Screen**.
4. The app now opens full-screen. Scoring works offline, and the app updates itself when the gateway serves
   a new version. It shows "A new version is ready" with a **Reload** button.

## 4. First match

1. **Teams** → create both teams. Add players, and optionally a logo and photos.
2. **Create match** → details, teams, format, playing XI, toss and officials. Every step saves automatically.
3. Open the match and score with the pad. On a keyboard you can also use `0`–`6`, `W` wicket, `D` wide,
   `N` no-ball, `B` bye, `L` leg bye and `U` undo.
4. Scorecards, commentary, the ball-by-ball editor (edit or delete any ball) and the audit log are in the
   match tabs. Export to PDF, image, CSV, JSON or a `.pcmatch` file.

## 5. Facebook Live

1. Open **facebook.com/live/producer** on any device. Choose **Streaming software** and copy the **Server URL**
   and the **Stream key**. Pocket Cricket never needs your Facebook password.
2. In the app: **Broadcast settings** → paste both → **Save** → **Test connection**. The gateway performs a
   real RTMPS handshake with Facebook and reports the result.
3. If the gateway has an `ACCESS_CODE`, enter it under **Streaming gateway** on the same screen.
4. Open the match → **GO LIVE** → allow camera and microphone. The readiness check shows camera, microphone,
   internet, gateway, measured upload speed, storage, battery, CPU pressure, encoder and destination.
5. Press **GO LIVE**. The badge says **CONNECTING** until Facebook accepts the stream, and only then **LIVE**.
6. Keep the studio open and on screen while live. The screen is kept awake. If the phone locks or you switch
   apps, the browser may pause the camera, and the app warns you before you close the tab.

## 6. Second phone (scorer)

1. On the camera phone in the studio: **Pair scorer phone**. A QR code appears.
2. On the second phone, either:
   - **Scan with the phone's normal camera app.** The link opens the app straight on the scorer screen. Or:
   - Open the app → **Scoring controller** → **Scan QR**. Or:
   - **Enter code**: type the room and code shown under the QR code.
3. Score on the second phone. The camera phone checks every ball and applies it exactly once, even
   after connection drops. The scorer phone never receives the stream key.

The pairing code expires after 10 minutes (renew it with **Make a new code**). Paired phones reconnect by themselves after a refresh.
**Forget paired phones** makes every phone scan again.

## 7. Language

**Settings → Language**: English or اردو. Urdu switches the whole app to right-to-left.

## 8. Backup and moving from the Android app

**Settings → Backup** downloads a JSON backup with teams, players, matches, ball-by-ball events and
(optionally) logos and photos. **Restore** merges a backup.

The web app reads the Android app's backup files (`pocket-cricket-backup` v1), so you can move all your data
across. Stream keys are never included in backups: enter yours again. See [SCHEMA.md](SCHEMA.md).

## Troubleshooting

| Problem | Fix |
|---|---|
| "Camera blocked" | Allow camera and microphone in the browser's site settings, and use the https address |
| Phone can't open the Network address | Same Wi-Fi? Some routers isolate clients (guest Wi-Fi): use a phone hotspot instead. Allow port 8443 in the computer's firewall. |
| "Streaming gateway not reachable" | Gateway not running, or wrong **Gateway address** in Broadcast settings |
| Stuck on CONNECTING | Run **Test connection**. Usually a wrong or expired stream key, or Facebook not reachable from the gateway. |
| Stream stops when the screen turns off | Keep the studio on screen. Plug the phone in. |
| Scorer phone shows "Camera phone is not online" | Open **Pair scorer phone** on the camera phone again (the studio must be open) |
