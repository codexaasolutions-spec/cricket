// Builds the HTTP(S) + WebSocket server. Exported for tests; src/index.ts starts it.
import http from 'node:http';
import https from 'node:https';
import { WebSocketServer } from 'ws';
import type { Config } from './config.js';
import { createHandler } from './http.js';
import { IngestSession, activeIngests } from './ingest.js';
import { Relay } from './relay.js';
import { clientIp, originAllowed } from './net.js';
import { RateLimiter } from './rateLimit.js';
import { log } from './log.js';

export interface RunningServer { server: http.Server | https.Server; relay: Relay; close(): Promise<void>; port: number }

export async function startServer(cfg: Config, tls: { key: string; cert: string } | null): Promise<RunningServer> {
  const handler = createHandler(cfg);
  const server = tls ? https.createServer({ key: tls.key, cert: tls.cert }, handler) : http.createServer(handler);
  server.headersTimeout = 20_000;
  server.requestTimeout = 60_000;
  const relay = new Relay(cfg);
  const ingestWss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false });
  const relayWss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024, perMessageDeflate: false });
  const ingestLimiter = new RateLimiter(10, 60_000);
  const relayLimiter = new RateLimiter(60, 60_000);

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const ip = clientIp(req, cfg);
    const deny = (code: number, msg: string) => { socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    if (!originAllowed(req, cfg)) return deny(403, 'Forbidden');
    if (url.pathname === '/ws/ingest') {
      if (!ingestLimiter.allow(ip)) return deny(429, 'Too Many Requests');
      ingestWss.handleUpgrade(req, socket, head, (ws) => { ingestWss.emit('connection', ws, req); new IngestSession(ws, cfg, ip); });
    } else if (url.pathname === '/ws/relay') {
      if (!relayLimiter.allow(ip)) return deny(429, 'Too Many Requests');
      relayWss.handleUpgrade(req, socket, head, (ws) => { relayWss.emit('connection', ws, req); relay.accept(ws, url.searchParams, ip); });
    } else deny(404, 'Not Found');
  });

  // WebSocket keep-alive so dead phones are noticed within ~30 s.
  const alive = new WeakMap<object, boolean>();
  for (const wss of [ingestWss, relayWss]) {
    wss.on('connection', (ws) => { alive.set(ws, true); ws.on('pong', () => alive.set(ws, true)); });
  }
  const pinger = setInterval(() => {
    for (const wss of [ingestWss, relayWss]) for (const ws of wss.clients) {
      if (alive.get(ws) === false) { ws.terminate(); continue; }
      alive.set(ws, false);
      try { ws.ping(); } catch { /* ignore */ }
    }
  }, 15_000);
  pinger.unref();

  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(cfg.port, cfg.host, () => resolve()); });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : cfg.port;
  log.info('gateway listening', { host: cfg.host, port, https: !!tls, ffmpeg: !!cfg.ffmpegPath, accessCode: !!cfg.accessCode });

  return {
    server, relay, port,
    close: async () => {
      clearInterval(pinger);
      for (const s of [...activeIngests]) s.shutdown('server shutting down');
      relay.stop();
      for (const wss of [ingestWss, relayWss]) for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
