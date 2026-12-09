# Deployment

The gateway is one Node.js process. It serves the built PWA, the JSON API and two WebSocket endpoints. It
keeps no database. Match data lives on the phones, and `DATA_DIR` holds only the self-signed certificate.

## A. Laptop at the ground (recommended for most clubs)

```bash
npm install && npm run build && npm start
```

- Phones join the laptop's Wi-Fi or hotspot and open `https://<laptop-ip>:8443`.
- Scoring and two-phone pairing need **no internet**.
- Facebook streaming needs internet on the laptop. A phone hotspot is fine.
- Upload needed: about the chosen video bitrate + 160 kbps. 720p standard ≈ 2.2 Mbps. The readiness check
  measures real upload speed from the phone to the gateway.
- Encoding cost: the gateway transcodes the phone's stream into H.264 for Facebook. One 720p30 stream with
  `X264_PRESET=veryfast` uses about one modern laptop core.

## B. Cloud server (VPS)

1. Ubuntu 22.04+ and Node 20.10+.
2. Copy the project folder to the server. Run `npm ci && npm run build`.
3. Create `.env` from `.env.example` and set at least:
   ```
   ACCESS_CODE=<long random code>          # phones enter it once in Broadcast settings
   ALLOWED_RTMP_HOSTS=*.facebook.com
   ```
4. **HTTPS:** pick one.
   - Direct: `HTTPS_MODE=files`, `TLS_CERT_FILE=…fullchain.pem`, `TLS_KEY_FILE=…privkey.pem`, `PORT=443`
     (grant the port with `setcap 'cap_net_bind_service=+ep' $(which node)`, or use a proxy).
   - Behind nginx or Caddy: `HTTPS_MODE=off`, `HOST=127.0.0.1`, `PORT=8080`, `TRUST_PROXY=1`.
5. Run it as a service (systemd):

```ini
# /etc/systemd/system/pocket-cricket.service
[Unit]
Description=Pocket Cricket gateway
After=network-online.target

[Service]
WorkingDirectory=/opt/pocket-cricket
ExecStart=/usr/bin/node server/dist/index.js
Restart=always
User=pcbs
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

### nginx reverse proxy (WebSockets!)

```nginx
server {
  listen 443 ssl http2;
  server_name cricket.example.com;
  ssl_certificate     /etc/letsencrypt/live/cricket.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/cricket.example.com/privkey.pem;
  client_max_body_size 5m;

  location /ws/ {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Host $host;
    proxy_read_timeout 1h;
    proxy_buffering off;
  }
  location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Host $host;
  }
}
```

Caddy: `cricket.example.com { reverse_proxy 127.0.0.1:8080 }`. Caddy handles WebSockets and certificates
automatically.

## C. Docker (not tested in the delivery environment)

```bash
docker build -t pocket-cricket .
docker run -d --name pcbs -p 8443:8443 -v pcbs-data:/data --env-file .env pocket-cricket
```

## D. Hosting the PWA separately (CDN / static host)

The PWA in `client/dist` is static and can be hosted anywhere with HTTPS. In that case:

- Set **Broadcast settings → Gateway address** on the phones to the gateway URL.
- Set `ALLOWED_ORIGINS=https://your-static-host` on the gateway (CORS and the WebSocket origin check).
- Serve `index.html`, `sw.js` and `manifest.webmanifest` with `Cache-Control: no-cache`, and serve
  `/assets/*` as immutable.
- Rewrite unknown paths to `/index.html` (SPA).

## F. Railway — one service (app + gateway together)

The gateway serves the PWA itself, so one Railway service is enough: same address for the app, the
video ingest and the two-phone relay (no CORS, no `VITE_GATEWAY_URL`).

1. Push the project to GitHub. In Railway: New Project → Deploy from GitHub repo.
2. Service → Settings:
   - Root Directory: leave empty (the `Dockerfile` and `railway.json` are at the repository root; Docker build,
     health check `/api/health`, 1 replica, no sleeping)
   - **Networking → Generate Domain**, target port `8080`
3. Service → Variables (Raw Editor):

   ```
   NODE_ENV=production
   HOST=0.0.0.0
   PORT=8080
   HTTPS_MODE=off
   TRUST_PROXY=1
   ACCESS_CODE=<your code, 6+ characters>
   ALLOWED_RTMP_HOSTS=*.facebook.com
   MAX_STREAMS=2
   MAX_ROOMS=500
   MAX_CONTROLLERS_PER_ROOM=4
   VIDEO_ENCODER=libx264
   X264_PRESET=veryfast
   ```

   Leave `ALLOWED_ORIGINS` unset (same origin is always allowed). The Facebook stream key is **not** a server
   variable: each phone enters it in Broadcast settings and it is stored encrypted on that phone.
4. Deploy, then open `https://<name>.up.railway.app/api/health` → `"ok":true,"ffmpeg":true`.
5. Phone: open `https://<name>.up.railway.app`, Broadcast settings → Gateway → enter the access code → Test.

Keep **one replica**: pairing rooms live in the gateway's memory. Each live stream uses about one vCPU for
x264 at 480p; raise resources (or lower `MAX_STREAMS`) accordingly.

Verified locally: with these variables the gateway serves the app and deep links, and behind a proxy
(`X-Forwarded-Host/Proto`) accepts WebSockets from its own https origin and refuses others (403).
**Not tested:** the Docker build and an actual Railway deployment.

## E. Vercel (app) + Render (gateway)

Vercel can host the PWA but **not** the gateway: Vercel functions cannot keep WebSocket connections open or
run ffmpeg for the length of a match. Without a gateway, scoring, graphics, recording and offline use work,
but **Facebook Live and two-phone pairing do not**. Run the gateway on a host that keeps a process running
(Render, Railway, Fly.io or any VPS).

1. **Gateway on Render** — New → Blueprint, pick the repository; `render.yaml` creates a Docker web
   service. Fill in:
   - `ALLOWED_ORIGINS` = your Vercel address, e.g. `https://pocket-cricket.vercel.app` (no trailing slash)
   - `ACCESS_CODE` = a code of 6+ characters (the phones enter it once)
   Use a paid instance: a free one sleeps when idle and is too slow to encode the video.
   Check `https://<gateway>.onrender.com/api/health` shows `"ok":true,"ffmpeg":true`.
2. **App on Vercel** — Import the repository, the repository root (`vercel.json` sets the
   install/build commands, output folder, SPA rewrites and cache headers). Add the environment variable
   `VITE_GATEWAY_URL = https://<gateway>.onrender.com` and deploy. It is baked in at build time, so redeploy
   after changing it. Phones can still override it under Broadcast settings → Gateway address.
3. On a phone: open the Vercel address, Broadcast settings → Gateway → enter the access code → **Test**, then
   enter the Facebook stream key.

Verified locally: the build embeds `VITE_GATEWAY_URL`; the gateway with `HTTPS_MODE=off`, `TRUST_PROXY=1`
answers CORS and accepts WebSockets only from `ALLOWED_ORIGINS` (other origins get 403). **Not tested:** an
actual Vercel or Render deployment and the Docker image (no Docker in the test environment).

## Security checklist

- [ ] `ACCESS_CODE` set (6+ chars) on any gateway reachable from the internet
- [ ] `ALLOWED_RTMP_HOSTS=*.facebook.com` (or your destinations), so the gateway cannot be used to push
      streams elsewhere
- [ ] Real TLS certificate for public servers
- [ ] `TRUST_PROXY=1` **only** behind your own proxy
- [ ] Logs are secret-safe: stream keys and the access code are masked (`••••`), but keep logs private anyway
- [ ] Keep Node.js and the image updated. Run `npm audit` periodically.

## Limits and sizing

`MAX_STREAMS` (default 3) limits concurrent ffmpeg transcodes. Each 720p stream needs about 1 CPU core and
about 150 MB RAM. Relay rooms are light: `MAX_ROOMS` 500 and `MAX_CONTROLLERS_PER_ROOM` 4.

Rate limits per IP:
- probe: 8/min
- upload test: 12/min
- ingest connects: 10/min
- relay connects: 60/min
