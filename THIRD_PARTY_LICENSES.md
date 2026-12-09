# Third-party licences and dependency report

All runtime dependencies are free, open source and compatible with distributing this app free of
charge (including commercially). No paid API, SDK or service is required.

| Dependency | Version | Used for | Licence |
|---|---|---|---|
| Kotlin standard library | 2.0.21 | Language runtime (app and core modules) | Apache 2.0 |
| kotlinx.coroutines (core, android) | 1.9.0 | Background work, flows | Apache 2.0 |
| AndroidX Core, AppCompat, Activity, Lifecycle (runtime, service, viewmodel, compose) | 1.15.0 / 1.7.0 / 1.9.3 / 2.8.7 | App framework, per-app language (Urdu), foreground service | Apache 2.0 |
| Jetpack Compose (BOM 2024.12.01: ui, material3, material-icons-extended, tooling) | BOM 2024.12.01 | User interface | Apache 2.0 |
| Navigation Compose | 2.8.5 | Screen navigation | Apache 2.0 |
| CameraX (core, camera2, lifecycle, view) | 1.4.1 | Camera capture, QR scanning preview | Apache 2.0 |
| Room (runtime, ktx, compiler via KSP) | 2.6.1 | Local SQLite database | Apache 2.0 |
| ZXing core | 3.5.3 | QR code generation and decoding for pairing | Apache 2.0 |
| JUnit (tests only) | 4.13.2 | Unit tests | EPL 1.0 (test-time only, not shipped) |

Build tools: Android Gradle Plugin 8.7.3, Gradle 8.11.1, KSP 2.0.21-1.0.28 — Apache 2.0.

## Implemented in this project (no third-party code)
- RTMP/RTMPS client, AMF0, FLV packaging (`core/rtmp`) — written from the public RTMP/FLV specs.
  We deliberately did **not** use FFmpeg (LGPL/GPL build complexity and large native size) or a
  third-party RTMP library, so the streaming path is small, auditable and fully tested here.
- Cricket rules engine, sync protocol, graphics engine, boundary detector, JSON codec.

## Not bundled
- **Fonts:** the phone's built-in `sans-serif-condensed` system font is used; no font files ship.
- **AI models:** no neural-network model is bundled. The boundary assistant is classical computer
  vision (frame differencing + tracking).
- **Graphics:** all themes, the logo and the icons are original work. No broadcaster or
  tournament branding is copied.

## Test-time tools (not shipped)
ffmpeg/ffprobe (LGPL/GPL, used only as an external process in tests to act as an RTMP server and
to inspect output) and OpenSSL (Apache 2.0, used to make a throw-away test certificate).
