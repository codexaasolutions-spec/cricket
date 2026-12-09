# Architecture

```mermaid
flowchart LR
  subgraph Phone1[Camera phone]
    CAM[CameraX] --> GL[OpenGL compositor\nGlRenderer]
    OV[OverlayComposer\ncore/overlay] -->|bitmap when changed| GL
    GL --> VENC[MediaCodec H.264\nsurface input]
    MIC[AudioRecord] --> AENC[MediaCodec AAC]
    VENC --> PUB[RtmpPublisher\ncore/rtmp]
    AENC --> PUB
    VENC --> REC[SegmentedRecorder\n5-min MP4]
    AENC --> REC
    ENG[MatchEngine\ncore/scoring] --> OV
    UI[Compose UI\nscoring pad] --> ENG
    SRV[SyncServer\ncore/sync] --> ENG
    CAM -->|192x108 luma| AI[BoundaryDetector\ncore/ai] -->|suggestion| UI
    ENG --> DB[(Room DB)]
  end
  PUB -->|RTMPS| FB[Facebook Live]
  subgraph Phone2[Scoring phone - optional]
    PAD[Scoring pad] --> CLI[SyncClient]
  end
  CLI <-->|HMAC-signed JSON frames over Wi-Fi/hotspot| SRV
```

## Modules
| Module | Kind | Responsibility |
|---|---|---|
| `core/scoring` | Pure Kotlin/JVM | Laws-based event-sourced engine (`MatchEngine`, `Rules`), state (`MatchState`), `Scorecard`, `CareerStats`, `Commentary`, JSON `Codec`, `DemoMatch` |
| `core/sync` | Pure Kotlin/JVM | Pairing secrets/QR payload, framed TCP protocol with HMAC + sequence numbers, `SyncServer`, `SyncClient`, `MatchCommandHandler` |
| `core/rtmp` | Pure Kotlin/JVM | RTMP handshake, AMF0, chunk writer/reader, FLV packaging, `RtmpPublisher` (queue, congestion control, reconnect), `RtmpProbe` |
| `core/overlay` | Pure Kotlin/JVM | `OverlayCanvas` abstraction, `BroadcastData`, 8 `Themes`, `Scorebars`, `Cards`, `Animations`, `OverlayComposer`, `GraphicsSettings` |
| `core/ai` | Pure Kotlin/JVM | `BoundaryDetector`, `ClipBuffer`, `Evaluation` |
| `app` | Android | UI, Room, Keystore, CameraX/GL/MediaCodec pipeline, foreground service, pairing, exports |

The core modules have no Android dependency, so the logic that has to be correct (cricket rules,
sync, streaming protocol, graphics layout) is unit-tested on any JVM. Future iOS, web or desktop
clients can reuse the engine and protocols directly (Kotlin Multiplatform) or port them from
these specifications.

## Key design decisions
- **Event sourcing for scoring.** The match is an ordered list of events. State is rebuilt by
  replay (under 1 ms for a full T20), so undo, editing ball 3.4 after ball 17.2, persistence and
  two-phone sync all use the same validated code path.
- **The camera phone is the single source of truth.** The scorer phone sends commands with unique
  ids. The camera phone validates, applies once and pushes snapshots. If the link drops, streaming
  continues and local scoring stays available.
- **Graphics are rasterised only on change.** A static scorebar costs one texture upload. During
  animations the overlay is redrawn per frame (about 5 ms at 720p on a desktop JVM).
- **Own RTMP stack.** Small, fully tested against ffmpeg, no native libraries, and TLS via the
  platform's `SSLSocket` with hostname verification.
- **Adaptive quality.** The publisher queue depth drives encoder bitrate changes. Thermal status
  and battery temperature cap frame rate and bitrate.
- **Recording safety.** MP4 segments every 5 minutes on keyframes. Recording stops with a visible
  warning below 300 MB free.

## Threads (camera phone)
UI (main) · GL render thread · video encoder callback thread · audio capture/encode thread · RTMP
writer thread · RTMP reader thread · sync accept/session threads · CameraX analysis thread (AI) ·
Room I/O (single-threaded dispatcher for ordered persistence).
