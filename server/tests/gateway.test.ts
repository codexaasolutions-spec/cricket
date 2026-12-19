// End-to-end tests of the running gateway: static hosting + headers, probe API, browser-style ingest
// (WebM MediaRecorder chunks → ffmpeg → RTMP server), and the two-phone relay with the real client
// sync protocol code.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import { startServer, type RunningServer } from '../src/server.js';
import { loadDotEnv, type Config } from '../src/config.js';
import { FFMPEG, exited, freePort, inspect, makeWebm, rtmpListener, sleep, tmp, waitFor } from './helpers.js';
import { MatchCommandHandler, PairingInfo, PairingSecrets, RelayHost, SyncController, SyncHost, connectControllerPipe, type Ack, type ConnectionState } from '../../client/src/core/sync/index.js';
import { Ball, Ev, MatchConfig, MatchEngine, matchRules, playerRef, teamSheet } from '../../client/src/core/scoring/index.js';

const staticDir = path.join(tmp, 'static');
fs.mkdirSync(path.join(staticDir, 'assets'), { recursive: true });
fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>PCBS</title>');
fs.writeFileSync(path.join(staticDir, 'assets', 'app.js'), 'console.log(1)');
fs.writeFileSync(path.join(tmp, 'secret.txt'), 'top secret');

function cfg(over: Partial<Config> = {}): Config {
  return {
    host: '127.0.0.1', port: 0, httpsMode: 'off', tlsCertFile: null, tlsKeyFile: null, dataDir: path.join(tmp, 'data'), staticDir,
    accessCode: null, allowedRtmpHosts: [], allowedOrigins: [], maxStreams: 2, maxRooms: 50, maxControllersPerRoom: 4,
    trustProxy: false, ffmpegPath: FFMPEG, videoEncoder: 'libx264', x264Preset: 'ultrafast', ...over,
  };
}

let gw: RunningServer;
let base: string;
beforeAll(async () => { gw = await startServer(cfg(), null); base = `http://127.0.0.1:${gw.port}`; });
afterAll(async () => { await gw.close(); });

describe('Config', () => {
  it('.env loader: comments, quotes, real env vars win', () => {
    const f = path.join(tmp, 'test.env');
    fs.writeFileSync(f, '# comment\nPCBS_T1=hello\nPCBS_T2="quoted value"\nPCBS_T3=from-file\n# PCBS_T4=no\n');
    process.env.PCBS_T3 = 'from-env';
    loadDotEnv([f, path.join(tmp, 'missing.env')]);
    expect(process.env.PCBS_T1).toBe('hello');
    expect(process.env.PCBS_T2).toBe('quoted value');
    expect(process.env.PCBS_T3).toBe('from-env');
    expect(process.env.PCBS_T4).toBeUndefined();
  });
});

describe('HTTP', () => {
  it('serves the app with security headers and SPA fallback', async () => {
    const r = await fetch(`${base}/`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('cache-control')).toBe('no-cache');
    expect((await fetch(`${base}/teams/abc`)).status).toBe(200);
    const asset = await fetch(`${base}/assets/app.js`);
    expect(asset.headers.get('cache-control')).toContain('immutable');
    expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404);
  });

  it('blocks path traversal', async () => {
    const r = await fetch(`${base}/..%2fsecret.txt`);
    expect([400, 403, 404]).toContain(r.status);
    expect(await r.text()).not.toContain('top secret');
  });

  it('health endpoint', async () => {
    const j = await (await fetch(`${base}/api/health`)).json();
    expect(j.ok).toBe(true);
    expect(j.ffmpeg).toBe(true);
  });

  it('upload test counts the body, rejects oversize and wrong methods', async () => {
    const ok = await fetch(`${base}/api/upload-test`, { method: 'POST', body: new Uint8Array(1_500_000) });
    expect(ok.status).toBe(200);
    expect((await ok.json()).bytes).toBe(1_500_000);
    expect((await fetch(`${base}/api/upload-test`)).status).toBe(405);
    const big = await fetch(`${base}/api/upload-test`, { method: 'POST', body: new Uint8Array(5 * 1024 * 1024) }).catch(() => null);
    if (big) expect(big.status).toBe(413);
  });

  it('CORS only for configured app origins', async () => {
    const other = await startServer(cfg({ allowedOrigins: ['https://app.example'] }), null);
    try {
      const b = `http://127.0.0.1:${other.port}`;
      const pre = await fetch(`${b}/api/probe`, { method: 'OPTIONS', headers: { origin: 'https://app.example', 'access-control-request-method': 'POST' } });
      expect(pre.status).toBe(204);
      expect(pre.headers.get('access-control-allow-origin')).toBe('https://app.example');
      const evil = await fetch(`${b}/api/health`, { headers: { origin: 'https://evil.example' } });
      expect(evil.headers.get('access-control-allow-origin')).toBeNull();
    } finally { await other.close(); }
  });

  it('probe validates input and reports friendly errors', async () => {
    const post = (body: unknown) => fetch(`${base}/api/probe`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const bad = await (await post({ serverUrl: 'https://facebook.com', streamKey: 'x' })).json();
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain('rtmps://');
    const port = await freePort();
    const refused = await (await post({ serverUrl: `rtmp://127.0.0.1:${port}/live/`, streamKey: 'FB-1-2-abc' })).json();
    expect(refused.ok).toBe(false);
    expect(refused.message).toContain('refused');
    const foreign = await fetch(`${base}/api/probe`, { method: 'POST', headers: { origin: 'https://evil.example' }, body: '{}' });
    expect(foreign.status).toBe(403);
  });

  it('access code and destination allow-list are enforced', async () => {
    const locked = await startServer(cfg({ accessCode: 'letmein-123', allowedRtmpHosts: ['*.facebook.com'] }), null);
    const b = `http://127.0.0.1:${locked.port}`;
    const post = (body: unknown) => fetch(`${b}/api/probe`, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
    expect((await post({ serverUrl: 'rtmp://127.0.0.1/live', streamKey: 'k' })).message).toContain('access code');
    expect((await post({ serverUrl: 'rtmp://127.0.0.1/live', streamKey: 'k', accessCode: 'letmein-123' })).message).toContain('does not allow');
    const verify = (code?: string) => fetch(`${b}/api/verify-code`, { method: 'POST', body: JSON.stringify({ accessCode: code }) });
    expect((await verify('letmein-123')).status).toBe(200);
    expect((await verify('LETMEIN-123')).status).toBe(401);
    expect((await verify()).status).toBe(401);
    expect((await fetch(`${b}/api/verify-code`, { method: 'POST', headers: { origin: 'https://evil.example' }, body: '{}' })).status).toBe(403);
    const ws = new WebSocket(`ws://127.0.0.1:${locked.port}/ws/ingest`);
    await new Promise((r) => ws.once('open', r));
    const msgs: Record<string, unknown>[] = [];
    ws.on('message', (d) => msgs.push(JSON.parse(String(d))));
    ws.send(JSON.stringify({ type: 'start', serverUrl: 'rtmps://live-api-s.facebook.com:443/rtmp/', streamKey: 'FB-1-2-x', accessCode: 'nope', mimeType: 'video/webm' }));
    await new Promise((r) => ws.once('close', r));
    expect(msgs.some((m) => m.type === 'error' && String(m.message).includes('access code'))).toBe(true);
    await locked.close();
  });
});

describe('Ingest (browser → gateway → RTMP)', () => {
  it('transcodes MediaRecorder WebM chunks and publishes H.264/AAC; LIVE only after the server accepted', async () => {
    const clip = path.join(tmp, 'clip.webm');
    makeWebm(clip, 6);
    const rtmpPort = await freePort();
    const out = path.join(tmp, 'ingest.flv');
    const listener = await rtmpListener(rtmpPort, out);
    const ws = new WebSocket(`ws://127.0.0.1:${gw.port}/ws/ingest`);
    await new Promise((r) => ws.once('open', r));
    const states: string[] = [];
    const msgs: Record<string, unknown>[] = [];
    ws.on('message', (d) => { const m = JSON.parse(String(d)); msgs.push(m); if (m.type === 'status' && states.at(-1) !== m.state) states.push(m.state); });
    ws.send(JSON.stringify({ type: 'start', serverUrl: `rtmp://127.0.0.1:${rtmpPort}/live/`, streamKey: 'test-key', mimeType: 'video/webm;codecs=vp8,opus',
      width: 640, height: 360, fps: 30, videoBitrate: 800_000, audioBitrate: 128_000, audioChannels: 1, hasAudio: true }));
    await waitFor(() => msgs.some((m) => m.type === 'accepted'), 10_000, 'accepted');
    expect(states.includes('LIVE')).toBe(false);
    await waitFor(() => states.includes('LIVE'), 15_000, 'LIVE');
    // Send the clip like MediaRecorder does: ~250 ms slices in real time.
    const data = fs.readFileSync(clip);
    const slices = 24;
    for (let i = 0; i < slices; i++) {
      ws.send(data.subarray(Math.floor((i * data.length) / slices), Math.floor(((i + 1) * data.length) / slices)));
      await sleep(250);
    }
    await sleep(3000);
    const last = [...msgs].reverse().find((m) => m.type === 'status') as { stats: { sentVideoFrames: number; bitrateBps: number } };
    expect(last.stats.sentVideoFrames).toBeGreaterThan(100);
    ws.send(JSON.stringify({ type: 'stop' }));
    await new Promise((r) => ws.once('close', r));
    expect(await exited(listener, 20_000)).toBe(true);
    const r = inspect(out);
    expect(r.info).toMatch(/Video: h264.*640x360/);
    expect(r.info).toMatch(/Audio: aac/);
    expect(r.errors).toBe('');
    expect(states).toContain('STOPPED');
  });

  it('a recorder restart (bitrate change) loses no pictures the encoder was still holding', async () => {
    const clip = path.join(tmp, 'segment.webm');
    makeWebm(clip, 4);
    const rtmpPort = await freePort();
    const out = path.join(tmp, 'segments.flv');
    const listener = await rtmpListener(rtmpPort, out);
    const ws = new WebSocket(`ws://127.0.0.1:${gw.port}/ws/ingest`);
    await new Promise((r) => ws.once('open', r));
    let live = false;
    ws.on('message', (d) => { if (JSON.parse(String(d)).state === 'LIVE') live = true; });
    ws.send(JSON.stringify({ type: 'start', serverUrl: `rtmp://127.0.0.1:${rtmpPort}/live/`, streamKey: 'test-key', mimeType: 'video/webm',
      width: 640, height: 360, fps: 30, videoBitrate: 800_000, audioBitrate: 128_000, audioChannels: 1, hasAudio: true }));
    await waitFor(() => live, 15_000, 'LIVE');
    const data = fs.readFileSync(clip);
    for (let segment = 0; segment < 3; segment++) {
      if (segment) ws.send(JSON.stringify({ type: 'segment', videoBitrate: 600_000 }));
      for (let i = 0; i < 16; i++) { ws.send(data.subarray(Math.floor((i * data.length) / 16), Math.floor(((i + 1) * data.length) / 16))); await sleep(250); }
    }
    await sleep(2500);
    ws.send(JSON.stringify({ type: 'stop' }));
    await new Promise((r) => ws.once('close', r));
    expect(await exited(listener, 20_000)).toBe(true);
    const r = inspect(out);
    expect(r.errors).toBe('');
    const frames = spawnSync(FFMPEG, ['-i', out, '-map', '0:v', '-f', 'framecrc', '-fps_mode', 'passthrough', '-'], { encoding: 'utf8' }).stdout.split('\n').filter((l) => /^0,/.test(l)).map((l) => Number(l.split(',')[2]));
    // 3 x 4 s at 30 fps; the old gateway lost 12 at every restart. Only the last encoder's lookahead may be cut by "stop".
    expect(frames.length).toBeGreaterThan(315);
    for (let i = 1; i < frames.length; i++) expect(frames[i]).toBeGreaterThan(frames[i - 1]);
  }, 60_000);

  it('never reports LIVE when the destination cannot be reached', async () => {
    const port = await freePort();
    const ws = new WebSocket(`ws://127.0.0.1:${gw.port}/ws/ingest`);
    await new Promise((r) => ws.once('open', r));
    const states: string[] = [];
    ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.type === 'status') states.push(m.state); });
    ws.send(JSON.stringify({ type: 'start', serverUrl: `rtmp://127.0.0.1:${port}/live/`, streamKey: 'k', mimeType: 'video/webm', width: 640, height: 360, fps: 30, videoBitrate: 800_000 }));
    await waitFor(() => states.includes('RECONNECTING'), 15_000, 'RECONNECTING');
    await sleep(1500);
    expect(states).not.toContain('LIVE');
    ws.close();
  });
});

describe('Two-phone relay with the real sync protocol', () => {
  const team = (id: string) => teamSheet({ id, name: `Team ${id}`, shortName: id.toUpperCase(), players: Array.from({ length: 11 }, (_, i) => playerRef({ id: `${id}${i + 1}`, name: `P${id}${i + 1}` })) });

  it('controller scores through the gateway relay; exactly-once across a relay reconnect', async () => {
    const engine = new MatchEngine(new MatchConfig({ id: 'm', title: 'Relay', teamA: team('a'), teamB: team('b'), rules: matchRules({ oversPerInnings: 20 }), tossWinnerId: 'a', tossDecision: 'BAT' }));
    engine.apply(Ev.startInnings('s', 0, 'a', 'a1', 'a2', 'b1'));
    const secrets = PairingSecrets.generate();
    const host = new SyncHost(secrets, new MatchCommandHandler(() => engine));
    const room = 'RELAY234';
    const relayHost = new RelayHost(base, room, 'host-token-abcdefghijklmnop', (pipe) => host.accept(pipe));
    let hostOnline = false;
    relayHost.onStatus = (online) => { hostOnline = online; };
    relayHost.start();
    await waitFor(() => hostOnline, 5000, 'host online');

    // Another phone cannot take over the room.
    const thief = new WebSocket(`ws://127.0.0.1:${gw.port}/ws/relay?role=host&room=${room}&token=someone-else-token-123`);
    const thiefMsg = await new Promise<string>((r) => thief.once('message', (d) => r(String(d))));
    expect(thiefMsg).toContain('another camera phone');

    const info = PairingInfo.forQr(room, secrets, 'Ground');
    const acks: Ack[] = [];
    const states: ConnectionState[] = [];
    const c = new SyncController(info, 'dev-1', 'Scorer', () => connectControllerPipe(base, room), {
      onAck: (a) => acks.push(a), onState: (s) => states.push(s),
    });
    c.start();
    await waitFor(() => states.includes('CONNECTED'), 8000, 'CONNECTED');
    c.send(MatchCommandHandler.eventCommand('c1', Ev.ball('b1', 0, Ball.runs(4))));
    await waitFor(() => acks.length === 1, 8000, 'ack');
    expect(acks[0].status).toBe('APPLIED');
    expect(engine.state.current!.runs).toBe(4);

    // The camera phone's gateway connection drops and comes back; the controller reconnects.
    relayHost.stop();
    await waitFor(() => states.includes('DISCONNECTED'), 8000, 'DISCONNECTED');
    relayHost.start();
    await waitFor(() => states.filter((s) => s === 'CONNECTED').length >= 2, 15_000, 'reconnected');
    c.send(MatchCommandHandler.eventCommand('c1', Ev.ball('b1', 0, Ball.runs(4)))); // resend same id
    c.send(MatchCommandHandler.eventCommand('c2', Ev.ball('b2', 0, Ball.runs(6))));
    await waitFor(() => acks.length === 3, 8000, 'acks');
    expect(acks.map((a) => a.status)).toEqual(['APPLIED', 'DUPLICATE', 'APPLIED']);
    expect(engine.state.current!.runs).toBe(10);
    c.stop(); host.stop(); relayHost.stop(); thief.close();
  });

  it('controller gets a clear message when the camera phone is offline', async () => {
    const e = await connectControllerPipe(base, 'NOHOST99').catch((x) => x);
    expect(String(e.message)).toContain('not online');
  });
});
