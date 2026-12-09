# Changelog

## 1.0.0 — 2026-12-09 (first source release)
### Added
- Event-sourced cricket scoring engine covering every extra, dismissal, retirement, penalty, free
  hit, super over, rain revision, undo, ball editing and an audit log.
- Scorecards (batting, bowling, extras, fall of wickets, partnerships, over-by-over), career
  statistics, automatic text commentary, CSV/JSON/PDF/image exports, full backup and restore.
- Broadcast graphics engine with 8 original themes, portrait and landscape layouts, 15 cards and
  12 animated events with configurable motion, duration, position, scale, opacity and safe area.
- From-scratch RTMP/RTMPS publisher with adaptive congestion handling, automatic reconnection and
  a test-connection probe; Facebook Live via server URL + stream key.
- Android app: Compose UI (English and Urdu RTL), match wizard with drafts, team and player
  management, single-phone studio with live camera preview and compact scoring pad, two-phone
  scoring controller (QR/manual/Wi-Fi discovery), readiness check, thermal/battery/network
  monitoring, segmented local recording, highlight clip export, Keystore-encrypted stream key.
- On-device AI boundary assistant (beta, suggestions only, confirm/reject/review).
- Free cloud APK build with GitHub Actions.

### Known limitations
See TEST_REPORT.md ("What was NOT tested") and docs/troubleshooting.
