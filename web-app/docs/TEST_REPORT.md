# Test report — web app 1.0.0

**Test environment**

| Item | Value |
|---|---|
| OS | Windows 11 Pro |
| Node.js | 24.19.0 |
| npm | 11.17.0 |
| Browser | Google Chrome 158 (headless) |
| ffmpeg | `ffmpeg-static` 5.3.0 |
| Date | 9 December 2026 |

Every result below was produced in this environment by the commands shown. Nothing is estimated.

## Summary

| Check | Command | Result |
|---|---|---|
| Typecheck (client app + client tests + server) | `npm run typecheck` | ✅ no errors (TypeScript 5.9 strict) |
| Production build | `npm run build` | ✅ PWA built (precache 13 files, ≈ 780 KB) + gateway compiled |
| Client unit/integration tests | `npm test -w client` | ✅ **76 / 76** |
| Gateway tests (real ffmpeg, RTMP/RTMPS, WebSockets) | `npm test -w server` | ✅ **22 / 22** |
| Browser end-to-end smoke test | `npm run test:smoke` | ✅ **11 / 11** steps |
| Production start over HTTPS | `npm start` (self-signed) | ✅ `/api/health` OK, SPA served over https |

## Client tests (`client/tests`)

| File | Tests | What is covered |
|---|---|---|
| `scoring.test.ts` | 26 | Strike rotation, boundaries, over completion, maidens, wides, no-balls + free hit (restricted dismissals), no-ball byes, byes/leg byes, caught/run-out new-batter ends, illegal dismissals rejected, chases (win by wickets/runs), tie + super over, undo, edit earlier ball (recalculates; invalidating edits rejected), duplicate ids applied once, bowler quota, highlights (hat-trick, fifty), retired hurt, penalty runs + revised target, last man stands, codec round trip, scorecard/career stats from real data |
| `randomized.test.ts` | 2 | 300 random complete matches checked against scorebook accounting identities; another 201 checked for result/score consistency |
| `sync.test.ts` | 10 | Two-phone protocol over in-memory pipes: QR link round trip (foreign links rejected), ordered events + snapshots, command resent after a disconnect applied exactly once, duplicate/stale undo, illegal events rejected, wrong secret rejected, manual code + rate limiting, expired code (trusted device still reconnects), host keeps scoring when the controller disappears, tampered frames refused |
| `overlay.test.ts` | 8 | Every theme renders inside the frame in landscape and portrait, transparent background, animations only for new balls (undo cancels), card and animation previews, long names fitted, settings JSON round trip + clamping, theme switch/hidden elements, rendering budget at 1280×720 |
| `detector.test.ts` | 9 | AI detector on synthetic video: ball crossing into a zone is suggested; noise, a slow fielder, a ball stopping short and camera shake are ignored; precision/recall report; evaluation math; clip buffer; zone string round trip |
| `data.test.ts` | 14 | IndexedDB repository (fake-indexeddb): teams cascade, draft → config → match, **diff persistence + reload recovery**, match-file import, backup round trip with images, damaged backup rejected **without partial writes**, recordings, draft JSON, **SecureStore** (ciphertext only, non-extractable key, survives reload), settings sanitising/clamping, looks, scorecard export lines, **PDF structure** (xref offsets), file names, i18n formatting, Urdu fallback and web strings |
| `scoreonly.test.ts` | 7 | Teams without players: a whole match runs to a result with only the scorer entering balls (automatic events are only batter/bowler selections, never runs/wickets/extras), undo removes the ball together with the automatic choice after it, mixed named vs score-only sides, overlay hides player lines and Playing XI for score-only sides, codec keeps the flag, editing a started match (names/colours/officials allowed; players, rules, score-only flag rejected), team with 0 players → score-only sheet, draft options round trip |

## Gateway tests (`server/tests`)

| File | Tests | What is covered |
|---|---|---|
| `rtmp.test.ts` | 10 | RTMP URL parsing, AMF0, chunk stream. Probe: refused, non-RTMP server, **real RTMP**, **real RTMPS** with a trusted certificate, and an untrusted certificate rejected. Publishing ~3 s of H.264/AAC to an ffmpeg RTMP server and an RTMPS (TLS) server, with the frame count verified. Reconnect after a forced network drop. |
| `gateway.test.ts` | 12 | `.env` loader. Security headers + SPA fallback; path traversal blocked; health; **upload-test endpoint** (size limit, method); **CORS only for configured origins**; probe validation and friendly errors; access code + destination allow-list. **Ingest E2E:** MediaRecorder-style WebM chunks → gateway → ffmpeg → RTMP server receives H.264 + AAC, and **LIVE is reported only after the server accepted**. LIVE is **never** reported when the destination is unreachable. **Two-phone relay** with the real client sync code: scoring through the gateway, exactly-once across a relay reconnect, and a clear message when the camera phone is offline. |

## Browser end-to-end smoke test (`scripts/smoke.ts`)

**Setup**
- The **built** app, served by the real gateway, in real headless Chrome.
- Chrome's fake camera and microphone stand in for the phone's devices.
- A local ffmpeg RTMP server stands in for Facebook.

| # | Step | Result |
|---|---|---|
| 1 | Onboarding → Home | ✅ |
| 2 | PWA manifest served, service worker registered | ✅ |
| 3 | Restore a backup through the Settings UI into IndexedDB | ✅ 175 events |
| 4 | Score two balls with the keyboard, **reload the page**, events and score still there | ✅ 177 events |
| 5 | Stream key typed in Broadcast settings; it is **not** found in plain text in localStorage or IndexedDB | ✅ |
| 6 | Studio: fake camera frames appear on the output canvas with graphics | ✅ |
| 7 | Second tab as the scorer phone pairs by room + code **through the gateway relay**; a ball scored there is applied **exactly once** on the camera phone | ✅ |
| 8 | Readiness check → GO LIVE → the gateway reports **LIVE** only after the RTMP server accepted | ✅ |
| 9 | The RTMP server received the composited broadcast: H.264 + AAC, 319 video frames in ≈ 12 s, **no decode errors** (average 845 kb/s against a 900 kb/s target) | ✅ |
| 10 | Urdu switches the document to RTL | ✅ |
| 11 | No uncaught exceptions or console errors in either tab | ✅ |

**Screenshots** (in `docs/screenshots/`) were checked by eye:
- home, desktop and mobile
- match hub, desktop and mobile
- Urdu RTL
- scorer phone
- studio while LIVE
- Graphics Studio

Three layout problems found this way were fixed and re-checked:
- the Graphics Studio preview overflowed;
- the WICKET label was clipped on narrow phones;
- studio buttons were hidden on desktop.

**Notes on the smoke test**
- The test stubs the Battery API to "charging". The readiness check correctly refused to go live on this
  laptop's real 18 % battery, and the test must not depend on the host battery.
- Bitrate: the first 2-second reading after GO LIVE can exceed the target (encoder start-up burst). The
  average over the whole stream was within the target.

## Not tested here (be aware)

| Item | Why | What to do |
|---|---|---|
| Streaming to the **real Facebook** RTMPS ingest | No Facebook account or stream key in this environment. RTMPS itself is tested against a TLS RTMP server. | Run **Test connection**, then a private/test stream, before a real match |
| **Real phones** (Android Chrome, iPhone Safari): camera quality, zoom/torch/focus, battery, heat over a long match | Only a desktop with a fake camera was available | Do a 30-minute rehearsal on the actual phones |
| **iOS Safari** in general | No Apple device | iOS has no vibration and limited camera controls. MediaRecorder writes MP4 there; the gateway accepts it, but this was not exercised. |
| Behaviour when the **phone screen locks** or the browser goes to the background while live | Needs a real phone | Keep the studio on screen. See the Help screen. |
| Long-duration runs (hours), memory growth | Time | Rehearse. Recording stops itself below 300 MB of free storage. |
| AI assistant accuracy on **real cricket footage** | No footage | Suggestions only, with manual confirmation. See the AI screen "How to test". |
| Clip cutting with real recordings in each browser | Needs real recordings | It re-records in real time. Download full segments as a fallback. |
| Restoring a backup **produced by the Android app** | The Android app could not be built here | The format is ported from the Kotlin source and tested with web-produced backups |
| Docker image | No Docker in this environment | The Dockerfile is provided but unbuilt |
| Screen readers | Not audited | Buttons have labels and dialogs use `role="dialog"`, but no full accessibility audit was done |

## How to rerun

```bash
cd web-app
npm install
npm run typecheck && npm test && npm run test:smoke
```

`npm run test:smoke` needs Chrome or Chromium. Set `CHROME_PATH` if it is not in a standard location.
