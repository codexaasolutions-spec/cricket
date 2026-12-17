# Real-time broadcast stability audit — 10 December 2026

Scope confirmed by the user: Application A is the scorer phone; Application B is the camera/broadcast phone in this repository. No separate application or external scoring API is involved. Audit performed before changing production code.

## Original architecture

```mermaid
flowchart LR
 A[Scorer UI / ControllerSession] --> O[Memory-only FIFO outbox]
 O --> C[SyncController / stop-and-wait]
 C <-->|HMAC authenticated WebSocket frames| R[Node gateway relay]
 R <--> H[Camera phone SyncHost]
 H --> V[MatchCommandHandler / MatchEngine]
 V --> L[LiveMatch]
 L --> DB[(IndexedDB async persist)]
 L --> G[OverlayComposer]
 G --> CV[Canvas camera + graphics]
 CV --> M[MediaRecorder]
 M --> I[Gateway ffmpeg / RTMP publisher]
 H -->|full encoded event history| C
 C --> E[Decode and replay entire match / mirror UI]
```

The camera match engine is authoritative. There is no HTTP polling for scoring; persistent WebSockets already exist. Streaming video has its own socket, separate from scoring. Do not replace these with a different transport unnecessarily.

## Source-confirmed defects

1. **Gateway keepalive registration is bypassed.** `server.ts` calls `handleUpgrade` and directly invokes the relay/ingest handler without emitting the WebSocketServer `connection` event. The `connection` listener that installs the `pong` callback consequently does not run. The shared pinger can terminate healthy sockets after its second sweep. This is a concrete reconnect/stability bug, not evidence that it alone caused the reported ten-minute delay.
2. **Duplicate snapshots.** A remote event calls `LiveMatch.changed → Services.onChanged → PairingHost.publish`, then `Session.loop` publishes again for APPLIED. Both serialize the full match history, sign and queue it. Snapshot cost grows with match length.
3. **Old state can overwrite new state.** ControllerSession discards the received snapshot version; SyncController does not enforce a snapshot revision. Frame replay protection authenticates frame ordering, not snapshot freshness or host restarts.
4. **No durable scorer outbox.** Connection retry retains unacknowledged commands in memory, but refresh discards them. UI can therefore silently lose unacknowledged input.
5. **ACK precedes persistence.** The host acknowledges an applied command before IndexedDB completion. Reloading the host in that interval can lose an acknowledged change. Duplicate command receipts for non-event operations are in memory only.
6. **Inconsistent size limits and no bounded backpressure.** Client frame limit is 4 MiB; relay forwards at most 1 MiB per inner frame and silently returns for some oversize host frames. Full snapshots can eventually enter an unproductive retry loop. WebSocket output and signed-send queues are not bounded. TCP FIFO can then deliver old data before new data.
7. **Lifecycle races.** SyncController.stop does not cancel an outstanding connect/handshake; RelayHost reconnect timers and callbacks are not tied to a socket generation. A late callback can affect a newer session. Explicit disconnect abandons pending scorer input without a recovery record.
8. **Repeated render work.** BroadcastEngine draws all text, gradients, panels and graphics on every camera frame even when graphics are static. A 60Hz worker posts callbacks for 25/30fps output. Clock-based auto-hide cards are considered animating throughout their hold time.
9. **Unbounded/stale animation cues.** Manual cues can queue without a limit; older queued cues run late. Automatic cues bound the count but have no age limit. Corrections with unchanged event count can leave an old cue running. Full-screen scorebar visibility switches at half entrance progress rather than at a stable graphic boundary.
10. **Canvas state recovery.** Several render functions save state without `finally`. A drawing error can leave transforms or alpha on the shared context, while the next frame is still rendered. This is a concrete mechanism for persistent position/opacity corruption; the user's exact footage has not been captured to prove which error triggered it.
11. **Diagnostics gaps.** RTT exists, but there is no last synchronized revision/time, pending-command age, stale-link status or delivery/recovery metric. `PairingHost.publish` silently swallows exceptions. Health ticks may overlap while browser APIs are pending.

## Measurement and implementation plan

Record a reproducible pre-change benchmark using real MatchEngine commands through the actual authenticated sync classes, explicitly labelled local test traffic. Record signed bytes, snapshot count, command-to-ack and command-to-mirror latency, frame render cost, process CPU and memory. Rerun the same workload after implementation. Browser smoke and real relay tests remain required; local/synthetic measurements are not mobile or WAN promises.

Preserve the HMAC handshake, replay protection, command IDs, existing score rules, encrypted secrets and offline data. Fix keepalive, bound transport queues, serialize host mutations, durably recover pending commands, add version/epoch-aware synchronization with compatible full snapshots and negotiated deltas, cache static overlays, stabilize cues and expose diagnostics. Keep full resynchronization for corrections and reconnects. Full audit conclusions, results and deployment limits will be recorded in STABILITY_REPORT.md.

No code evidence currently establishes a fixed ten-minute delay. That incident needs device/network traces; the source-confirmed mechanisms above can cause retry loops, staleness and main-thread congestion and are being addressed independently.
