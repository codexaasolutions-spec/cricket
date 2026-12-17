# Broadcast performance and stability report

10 December 2026. Scope: this repository's scorer phone and camera/broadcast phone. The existing scoring rules, Pocket identity, HMAC pairing, encrypted stream keys, offline storage and deployment environment are preserved. No dependencies were added. Low battery remains a warning and never blocks GO LIVE.

## Architecture and cause analysis

The pre-change diagram and source findings were recorded before implementation in [STABILITY_AUDIT.md](STABILITY_AUDIT.md). Scoring already used persistent WebSockets; HTTP polling was not the cause. The camera match engine remains authoritative.

| Source-confirmed issue | Implementation |
|---|---|
| Gateway upgraded sockets bypassed the `connection` event, so `pong` listeners were not installed | Emit the connection event for both ingest and relay upgrades. Healthy sockets survive keepalive sweeps. |
| A remote delivery could publish a full historical snapshot twice | Cache encoding by engine-state identity; coalesce publishing, skip identical snapshots and retain only the newest unsent snapshot per peer. |
| Every update transferred the entire event history | Negotiate `snapshot_delta_v1`; send a validated common-prefix/event-tail patch. Full state remains the recovery/legacy path. |
| Mismatched 4 MiB client / 1 MiB relay frame limits and unbounded queues | Align individual frames at 1 MiB, bound queues at 8 MiB and close congested links for recovery. Negotiate bounded snapshot chunks for large recovery payloads, with an 8 MiB assembly limit. No silent truncation. |
| Receiver ignored snapshot versions | Check revision, host epoch, patch base revision and chunk ordering. Ignore older/duplicate revisions; request a full resync on a gap. Frame HMAC and strict per-session sequence checks remain mandatory. |
| Pending scorer commands vanished on refresh | Encrypt the FIFO journal in the existing SecureStore. Save before transmission; remove only after ACK; resend original IDs after reconnect. Disk errors and pending counts are visible. |
| Host ACK preceded durable storage | Serialize remote handlers; atomically commit match events, audit/status and command receipt before ACK. Keep uncommitted results for storage retries so undo/graphics cannot execute twice. Receipts survive host refresh. |
| Same-ID ball edits were not written because persistence compared IDs only | Compare event contents too; persist the changed suffix. Regression verifies corrected score after reopening IndexedDB. |
| Late connection/camera callbacks could outlive their screen | Generation checks, single start promises, tracked reconnect/handshake timers, closed old pipes and camera cleanup. Paired-device trust is stored encrypted for refresh recovery. |
| Static graphics were rasterized on every camera frame | Transparent overlay raster cache, invalidated by state/settings/images, animation activity and scheduled card transitions. Camera frames are always composited separately. |
| A rendering exception could leave transforms/clips/alpha on the next frame | Track canvas state depth and restore all nested states in `finally`; graphics failure cannot corrupt camera context. |
| Stale manual cues could queue indefinitely, and corrections left obsolete cues running | Bound cue count and age; cancel on correction/undo; stable repeated-card cues, fixed score slots, consistent motion origin and restrained zoom. |
| Health/RTT updates repeatedly revalidated score pads | Memoize scoring panels independently of changing stream and connection diagnostics. Suppress unchanged diagnostics notifications. |

### Additional failures found by the longer browser test

The new 35-second live test failed repeatedly before the final fixes. Warning-level encoder logs exposed a DTS-ordering error. FFmpeg's [FLV muxer source](https://raw.githubusercontent.com/FFmpeg/FFmpeg/n6.1.1/libavformat/flvenc.c) rejects packets whose DTS precedes its initial timestamp. Recorder segments and independent audio/video clocks were not normalized before FLV muxing. Video timestamps are now rebased, audio uses asynchronous resampling with first PTS zero, negative timestamps are normalized, and interleave buffering is bounded. The existing publisher retains a monotonic offset across encoder segments. Diagnostic logs now retain the relevant preceding warnings, not just the terminal error.

The optimized worker initially exposed a separate cadence error: a 25Hz ticker combined with a 20fps throttle skipped alternating ticks, producing about 13fps and keeping overload protection active. The ticker now follows the selected frame rate, retains frame phase, and uses overload/recovery hysteresis. The longer test subsequently sustained approximately 25fps without a reconnect or decoded-video error. This failure and fix were measured, not assumed away.

No captured incident trace establishes that these defects individually explain the user's exact ten-minute delay. The changes remove confirmed retry, backlog, stale-state, rendering and persistence failure mechanisms; incident-specific causation still needs device/network traces.

## Revised data flow

```mermaid
flowchart LR
 UI[Scorer input] --> J[Encrypted durable FIFO journal]
 J --> C[Version-aware SyncController]
 C <-->|Authenticated bounded frames| R[Gateway relay + working keepalive]
 R <--> H[Serialized camera-phone SyncHost]
 H --> E[Same cricket engine]
 E --> D[(Atomic events + audit + command receipt)]
 D --> ACK[Durable ACK]
 ACK --> J
 E --> G[OverlayComposer + cached transparent layer]
 G --> V[Camera + graphics output canvas]
 V --> M[MediaRecorder]
 M --> F[Timestamp-normalized ffmpeg]
 F --> P[RTMP/RTMPS publisher]
 H --> S[Coalesced snapshots / deltas / recovery chunks]
 S --> C
 C --> X[Validated mirror + sync diagnostics]
```

## Before-and-after measurements

Raw evidence is in [performance/](performance/). The isolated benchmark uses actual authenticated sync classes and real MatchEngine commands over an in-memory test transport: 400 historical commentary events plus 100 valid wide deliveries. It excludes production IndexedDB ACK latency and WAN/mobile conditions. Rendering uses native Canvas on a synthetic field, not camera footage.

| Metric | Before | After, isolated recorded sample |
|---|---:|---:|
| Signed host traffic during 100 updates | 12,226,167 bytes | 46,757 bytes |
| Snapshot deliveries counted in the sample | 199 | 100 |
| Command ACK latency p50 / p95 | 4.66 / 5.99 ms | 4.33 / 5.48 ms |
| Command-to-mirror latency p50 / p95 | 4.03 / 5.40 ms | 3.92 / 5.04 ms |
| Static overlay frame cost p50 / p95 | 0.914 / 1.586 ms | 0.017 / 0.054 ms |
| Graphics rasters for 300 static output frames | 300 | 1 raster + 299 cache reuses |
| Process CPU time for benchmark | 1,438 ms | 843 ms |
| End-to-end benchmark wall time | 1,403 ms | 1,488 ms |

Traffic fell about 99.6% for this workload. CPU/wall timings are noisy: the full-suite sample in `latest.json` recorded different CPU/latency values because other tests ran concurrently. The table is not a statistically controlled production speed guarantee. Heap deltas are affected by garbage collection and are not proof of absence of leaks.

The final real WebSocket soak requested 300 seconds of paced traffic and finished in 354.2 seconds including command processing/recovery. It delivered **1,500/1,500** updates with **zero lost and zero duplicated events**, and exactly the two injected disconnects. Recovery was **559ms and 565ms**. ACK latency p50/p95/max was **5.68/10.82/57.16ms**. Check `websocket-soak-300s.json` / `websocket-soak.json` for CPU and heap samples. The preceding 90-second run and normal shorter suite also passed. These tests use the real relay and rules engine but not production IndexedDB receipts or a mobile network; the browser test separately exercises durable integration.

The final headless Chrome run uses a synthetic camera/microphone and an actual local RTMP receiver. It rendered approximately **25fps** for a 25fps preset with **zero reconnects and zero dropped frames**, reused the cached graphics during the 35-second measurement window, and received **948 H.264/AAC frames with zero decode errors**. Chrome reported **0.935 seconds** of renderer task time during that window. JS heap changed from **11.20MB to 4.84MB**; collection affects this measurement. GPU utilization and real device thermals were not measured. Exact values are in `browser-render.json`.

## Executed validation

Final executed results: **99/99 client tests**, **23/23 gateway tests** (including the extended relay soak), **15/15 browser smoke checks**, client/test/server typechecking and production build passed. `git diff --check` passed. New stability suite alone: **18/18**.

- Client suite: scoring, random match accounting, persistence, secure storage, rendering, original sync tests and new stability faults. Final counts are recorded below and in command output.
- Gateway suite: real ffmpeg RTMP/RTMPS, ingest, relay and sustained real WebSocket scoring.
- Fault tests cover rapid/two-controller input, disconnect/reconnect, stale/duplicate/out-of-order data, large snapshot chunks, scorer journal restoration, durable host receipts, storage failure/retry, same-ID correction reload, encryption, lifecycle cancellation, high-frequency graphics invalidation, stale cue expiry, scheduled cards and canvas recovery.
- Browser smoke: real PWA, encrypted keys, remote scoring, scorer refresh, synchronized revision display, 35-second live/cache/cadence check, decoded output pixels, responsive gallery, Urdu and console exceptions. Browser input is a labelled fixture; it is not a real match or Facebook test.
- TypeScript client/tests/server, production client/server build and diff whitespace validation executed.

## Files changed

- `server/src/server.ts`, `relay.ts`, `ingest.ts`: keepalive, bounded forwarding, encoder timestamps and logging.
- `client/src/core/sync/{controller,host,handler,protocol,relay,snapshots}.ts`: reliable ordered delivery, durable-journal integration, negotiated efficient state transfer and lifecycle cleanup.
- `client/src/{app/{live,pairingHost,controllerSession},data/{db,repository}}.ts`: durable receipts, pairing recovery and correct persistence.
- `client/src/broadcast/{engine,ingest,overlayLayer}.ts`: cached composition, cadence/overload control, watchdogs and diagnostics.
- `client/src/core/overlay/{composer,animations,canvas2d,scorebars}.ts`: stable positions/cues and context recovery.
- `client/src/ui/screens/{ControllerScreen,BroadcastStudioScreen}.tsx`, `i18n/strings.ts`: sync health and diagnostics download, lifecycle handling and isolated scoring renders.
- New benchmark/stability/relay-soak tests, `scripts/smoke.ts`, schema/audit/report documents and raw metric JSON.

## Deployment and compatibility

1. Between broadcasts, export a match backup and close old app tabs on both phones.
2. Run `npm ci`, `npm run typecheck`, `npm test`, `npm run build`, then restart the existing gateway with `npm start`. PowerShell can use `npm.cmd` if `npm.ps1` is blocked. Existing HTTPS, access-code, origin, allow-list and ffmpeg configuration remain in place.
3. Reload/update the PWA on both phones. IndexedDB v1 upgrades to v2 by adding command receipts; existing matches, events, keys and images are retained. Old tabs may need closing to release their database connection.
4. Reopen the camera match and pairing session, then reconnect the scorer. Expired pairing invitations reject new devices; stored trusted devices can reconnect. Explicitly renewing/revoking credentials may require pairing again.
5. Confirm scorer revision/last-update/status, score one delivery, correct/undo it, and perform a private destination stream on the actual phones before a public match. Studio → Download diagnostics saves only local status/output/graphics metrics, not stream keys or pairing secrets.

Protocol v1's handshake, command, ACK and full-snapshot fields remain supported. Delta and chunk messages are only sent after feature negotiation. Old clients keep their existing full-snapshot size limits; update both phones to use large-snapshot recovery. Host epoch changes distinguish restarts from stale revisions. The scorer queue is bounded at 512 commands; when full, new input is refused visibly while existing pending input is retained. An ACK means durable host commit, not that Facebook viewers have received a frame.

## Remaining limitations and readiness

Production builds and the executed automated/local broadcast checks provide a deployable candidate for field rehearsal. They do not certify unattended multi-hour international broadcasting. No real Android/iPhone, weak cellular/Wi-Fi, Safari hardware encoder, real Facebook ingest or multi-hour heat/battery run was available. The finite real relay soak and short browser video window must not be described as an hours-long endurance test. GPU memory/utilization and physical A/V lip-sync were not audited.

Browser background/lock restrictions remain; keep the camera studio visible. Clearing site storage removes encrypted pending commands and match data. An I/O failure prevents a durable ACK and is displayed; it cannot be solved by network retries alone. Every successful remote command is recoverable by its ID, but two operators entering the same physical ball with different IDs are distinct commands, not automatically identifiable duplicates. Match replay remains linear in event-history length; negotiated deltas remove network bloat but do not turn the rules engine into a new incremental implementation.
