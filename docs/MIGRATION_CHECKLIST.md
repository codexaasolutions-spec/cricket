# Android → Web migration checklist

**Legend:**
- ✅ ported with the same behaviour
- 🔁 ported using the browser equivalent (difference noted)
- ⚠️ browser limitation, with the workaround stated

No feature was removed in the port. (The Android/Kotlin source was deleted afterwards at the owner's request; this table records what it contained.)

## Scoring engine (`core/scoring` → `client/src/core/scoring`)

| Feature | Status | Notes |
|---|---|---|
| Laws-based engine: wides, no-balls, free hits, byes, leg byes, penalties, all dismissals, retirements, strike rotation, overs, bowler limits, targets, ties, super overs, rain revisions (`ReviseTarget`) | ✅ | Line-by-line port, same JSON event encoding |
| Undo, edit any ball, delete ball, audit log | ✅ | Ball-by-ball tab + audit tab |
| Validation before applying (no impossible input) | ✅ | `wouldAccept`; the app never invents runs, wickets or extras |
| Scorecard, statistics, career stats, commentary | ✅ | Players screen shows career stats |
| 300 random matches checked against scorebook identities | ✅ | `tests/randomized.test.ts` |
| Commentary text-to-speech | 🔁 | Web Speech API (`speechSynthesis`); the available voices depend on the device |

## Match management UI

| Feature | Status | Notes |
|---|---|---|
| Onboarding, Home, Teams (logos, colours, players, photos, reorder), Players + career stats | ✅ | |
| 6-step match wizard with autosaved drafts | ✅ | Draft id kept in the URL, so it survives a refresh |
| Match hub: score pad, scorecard, worm chart, commentary, ball-by-ball editor, audit | ✅ | Keyboard shortcuts added for laptops |
| History, Settings, Help, Licences | ✅ | Licences screen lists the web dependencies (incl. the ffmpeg GPL note) |
| Exports: PDF, PNG, CSV, JSON, `.pcmatch` | 🔁 | PDF is built in the browser (JPEG pages in a minimal PDF). Uses the Web Share API when available, otherwise downloads. |
| Backup / restore | ✅ | Same format; optionally includes images; validated before writing |
| English + Urdu, RTL | ✅ | 456 strings converted from the Android `strings.xml` files, plus web-only strings in both languages |
| Haptics | 🔁 | `navigator.vibrate`. ⚠️ iOS Safari has no vibration. |
| Keep screen on | 🔁 | Screen Wake Lock API |

## Broadcast studio

| Feature | Status | Notes |
|---|---|---|
| Camera preview with graphics composited into the outgoing video | 🔁 | getUserMedia → canvas (camera + `OverlayComposer`) → `captureStream`. The preview *is* the output canvas, so viewers see exactly what the operator sees. |
| Front/back camera, camera choice, orientation, rotation fix | ✅ | Plus a device picker for USB or extra lenses |
| Zoom, torch, exposure, tap to focus | 🔁 | Through `MediaStreamTrack` constraints. ⚠️ Shown only where the browser or device supports them (mostly Android Chrome); iOS Safari exposes few of these. |
| Mute, audio meter, stereo, microphone choice | 🔁 | WebAudio graph (gain, analyser, MediaStreamDestination) |
| Quality presets, custom bitrate and fps, low-end mode | ✅ | Presets the browser encoder can't do are disabled (Media Capabilities API) |
| Adaptive bitrate | 🔁 | Decided from the uplink backlog and gateway stats. The recorder restarts with a new bitrate; the RTMP session continues. |
| RTMPS publish to Facebook | 🔁 | **Through the gateway** (browsers can't open RTMP). LIVE is shown only after the RTMP server accepts. |
| Test connection (real handshake) | 🔁 | `/api/probe` on the gateway |
| Reconnection on network loss | ✅ | Browser ↔ gateway and gateway ↔ Facebook both reconnect with backoff |
| Readiness check | 🔁 | Camera, microphone, internet, gateway, **measured** upload, storage, battery, CPU pressure, encoder and destination. ⚠️ Battery *temperature* and thermal status are not available to web pages: CPU Compute Pressure and frame-time overload are used instead. |
| Thermal/overload protection | 🔁 | Lowers fps and bitrate when frames start to drop or pressure is serious |
| Foreground service (stream continues with the screen off) | ⚠️ | Not possible in a browser. A wake lock keeps the screen on, a worker timer keeps frames flowing in a background tab, and the app warns before closing the tab while live. Locking the phone can still pause the camera: documented in Help and INSTALLATION. |
| Local recording in 5-minute segments, clean-feed option | 🔁 | MediaRecorder into IndexedDB (WebM, or MP4 on Safari). Download from Clips → Recordings. Stops with a warning below 300 MB free. |
| Highlight marks + clip export | 🔁 | ⚠️ Browsers have no remuxer, so a clip is cut by playing the segment and re-recording the range. It takes as long as the clip. |
| Graphics control in the studio (15 cards, scorebar, replay animations) | ✅ | |
| AI boundary assistant (suggestions only, confidence, manual confirm/reject, clip review) | ✅ | Runs in a Web Worker on downscaled frames. Never applies runs by itself. |

## Graphics

| Feature | Status | Notes |
|---|---|---|
| 8 themes, portrait + landscape, 15 cards, 12 animated events | ✅ | Same drawing code, through a Canvas2D backend |
| Graphics Studio: elements, layout, animations, team colours, saved looks, JSON import/export | ✅ | Same JSON format as Android |

## Two-phone scoring

| Feature | Status | Notes |
|---|---|---|
| QR pairing, manual code, HMAC-authenticated frames, replay protection, exactly-once commands, reconnection | ✅ | The same protocol code, verified by the sync tests and the browser smoke test |
| Pairing link opened from the phone's own camera app | ✅ | New on web: the QR code is a link that opens the scorer screen. The secret stays in the fragment and is removed from history. |
| Direct phone-to-phone TCP on the local Wi-Fi, mDNS discovery ("Found on Wi-Fi") | ⚠️ | Browsers cannot listen for connections or use mDNS. The phones meet through the gateway relay instead. With the gateway on a laptop on the local network, **no internet is needed**. Discovery is replaced by the QR code or room + code. |
| Camera phone stays the single source of truth; scorer validates locally first | ✅ | |
| Pairing restored after a refresh (both phones) | ✅ | Stored encrypted in the secure store |

## Security and privacy

| Feature | Status | Notes |
|---|---|---|
| Never ask for the Facebook password | ✅ | |
| Encrypted stream key | 🔁 | AES-256-GCM with a non-extractable WebCrypto key (in place of the Keystore) |
| Stream key never sent to the scorer phone, never in backups or logs | ✅ | The gateway masks it in logs |
| No secrets in the bundle, no hard-coded credentials | ✅ | Gateway settings come only from the environment or `.env` |
| Gateway abuse protection | New | `ACCESS_CODE`, `ALLOWED_RTMP_HOSTS`, origin checks, rate limits, CSP and HSTS |

## Interoperability

- An Android camera phone and a web scorer phone (or the other way round) **cannot pair with each other**,
  because the transports differ (direct TCP vs. gateway relay). Use the same app on both phones.
- Match data moves freely between them through backup and `.pcmatch` files.
