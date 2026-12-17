# Gateway API

Base URL: the gateway origin, for example `https://192.168.1.3:8443`.

**Security on every response:** CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy: no-referrer`,
`X-Frame-Options: DENY`, `Permissions-Policy`.

**Origin checks:**
- POST endpoints and WebSocket upgrades accept same-origin requests and requests with no `Origin`
  (native tools). Origins listed in `ALLOWED_ORIGINS` are also accepted and get CORS headers.
- Any other origin is refused.

## HTTP

### `GET /api/health`

```json
{ "ok": true, "version": "1.0.0", "ffmpeg": true, "accessCodeRequired": false, "activeStreams": 0, "maxStreams": 3, "time": 1765290000000 }
```

### `GET /api/lan`

The gateway's LAN addresses, used to tell users which address to open on the phones.

```json
{ "addresses": ["192.168.1.3"], "port": 8443, "https": true }
```

### `POST /api/verify-code` — check the access code

Used by Broadcast settings → Gateway → Save, so a wrong code is reported there instead of at GO LIVE.
Same origin check and rate limit as `/api/probe`; the code is compared in constant time and never logged.

Request: `{ "accessCode": "…" }` → `200 { "ok": true, "accessCodeRequired": true }`, `401` wrong or missing code,
`403` foreign origin, `429` too many attempts.

### `POST /api/probe` — "Test connection"

Performs a real RTMP(S) connect + publish handshake with the destination, then disconnects. No media is
sent. Rate limit: 8 per minute per IP.

Request:

```json
{ "serverUrl": "rtmps://live-api-s.facebook.com:443/rtmp/", "streamKey": "FB-…", "accessCode": "optional" }
```

| Status | Body |
|---|---|
| 200 | `{ "ok": true, "ms": 412 }` |
| 200 | `{ "ok": false, "message": "Facebook refused the stream key …", "retryable": false }` |
| 400 | Invalid URL or key |
| 401 | Wrong access code |
| 403 | Destination host not in `ALLOWED_RTMP_HOSTS`, or origin refused |
| 429 | Rate limited |

### `POST /api/upload-test`

The body is any bytes, up to 4 MiB. The gateway counts the bytes and discards them. The readiness check uses
this to measure real upload speed. Rate limit: 12 per minute per IP.

| Status | Body |
|---|---|
| 200 | `{ "ok": true, "bytes": 1500000 }` |
| 413 | Body over 4 MiB |
| 405 | Not a POST |
| 429 | Rate limited |

### Static files

- Any other GET path serves the PWA.
- Unknown extension-less paths fall back to `index.html` (SPA routing). Missing assets return 404.
- `index.html`, `sw.js` and the manifest are served `no-cache`. `/assets/*` is served immutable.

## WebSocket `/ws/ingest` — browser video → RTMP(S)

The client is `client/src/broadcast/ingest.ts`.

| Direction | Message | Meaning |
|---|---|---|
| → | `{"type":"start","serverUrl","streamKey","accessCode","mimeType","width","height","fps","videoBitrate","audioBitrate","audioChannels","hasAudio"}` | Start a session. Values are clamped (≤1920 px, 15–30 fps, 0.3–8 Mbps). |
| ← | `{"type":"accepted"}` | Parameters valid. The encoder and RTMP client are starting. This is **not** live yet. |
| → | *binary* | MediaRecorder chunks (WebM/MP4) of the current segment |
| ← | `{"type":"status","state":"CONNECTING\|LIVE\|RECONNECTING\|FAILED\|STOPPED","message","stats":{…}}` | Sent every second and on every change. `LIVE` only after the RTMP server answered `NetStream.Publish.Start`. |
| → | `{"type":"segment","videoBitrate"?}` | The recorder restarted (fresh container header), for example on adaptive bitrate. The gateway restarts its decoder and the RTMP session continues. |
| ← | `{"type":"restart-recorder","reason"}` | The gateway could not decode the stream. The client starts a new segment. |
| → / ← | `{"type":"ping","at"}` / `{"type":"pong","at"}` | Round-trip time |
| → | `{"type":"stop"}` | End the broadcast |
| ← | `{"type":"error","message"}` | Fatal (wrong access code, host not allowed, gateway full …). The socket closes with 1008. |

`stats` has these fields: `bitrateBps`, `bytesSent`, `queuedBytes`, `droppedVideoFrames`, `sentVideoFrames`,
`reconnects`, `encoderFps`, `encoderSpeed`.

**Reconnects:**
- If the RTMP connection drops, the gateway reconnects with backoff (`RECONNECTING`). The browser keeps
  sending.
- If the WebSocket drops, the browser reconnects and sends `start` again.

## WebSocket `/ws/relay?role=host|controller&room=ROOM[&token=…]` — two-phone link

**The relay only routes text frames.** The sync protocol on top of it (`client/src/core/sync`) authenticates
every frame end to end:
- an HMAC-SHA256 challenge/response, keyed by the QR secret or the manual code;
- per-frame sequence numbers and MACs;
- command ids, so every command applies exactly once.

The relay never sees the pairing secret.

**Host (camera phone).** Connects with `role=host&room=…&token=…`, where the token is 16–128 random URL-safe characters
that prove ownership of the room. The relay answers `{"relay":"ready"}`. After that:
- `{"type":"open","conn"}` — a controller arrived.
- `{"type":"data","conn","data"}` — a frame from a controller.
- `{"type":"close","conn"}` — a controller left.

The host replies with `{"type":"data","conn","data"}`. It closes a controller with `{"type":"close","conn"}`.

**Controller (scorer phone).** Connects with `role=controller&room=…` and sends and receives raw protocol
frames.

**Close codes:**

| Code | Meaning |
|---|---|
| 4400 | Bad request |
| 4403 | Room owned by another host |
| 4404 | Camera phone not online |
| 4409 | Host replaced by a newer connection |
| 4410 | Camera phone went offline |
| 4429 | Too many scoring phones |
| 4503 | Relay full |

### Scoring reliability extensions (protocol v1, negotiated)

New controllers advertise `features: ["snapshot_delta_v1", "snapshot_chunks_v1"]` in `hello`. Older peers retain full `snapshot` messages. `welcome` and snapshots include a host `epoch`; revisions are monotonic within it. Full snapshots remain `{t:"snapshot",version,epoch,data}`. A delta is `{t:"snapshot_delta",version,epoch,baseVersion,prefix,events}`: preserve the common event prefix, then replace the suffix with the supplied encoded events. A wrong base revision requests `{t:"snapshot_request"}`. Reconnect always starts from full state. Old/duplicate revisions cannot overwrite newer state.

Large full/delta recovery messages can be JSON-serialized into authenticated `{t:"snapshot_chunk",version,epoch,count,index,data}` frames. Parts are ordered, bounded and reassembled before applying a revision; maximum assembly is 8 MiB. Individual signed frames stay below the relay's 1 MiB limit. Receive/send/socket queues are bounded; congestion closes the connection for full recovery rather than accumulating minutes of old state. Scoring commands are journalled before sending and ACKed after the authoritative match and receipt transaction commits. Transport ACKs do not measure viewer video latency. See STABILITY_REPORT.md for deployment and diagnostics.

### Pairing link (QR code)

`https://<gateway>/?pair=1&room=ROOM#v=1&s=<base64url 32-byte secret>&e=<expiry ms>&n=<session name>`

The secret is in the fragment, so browsers never send it to any server. The app removes it from the address
bar and history straight after reading it.
