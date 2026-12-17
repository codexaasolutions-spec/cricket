import { expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { startServer } from '../src/server.js';
import type { Config } from '../src/config.js';
import { tmp, FFMPEG, waitFor, sleep } from './helpers.js';
import { DemoMatch, MatchEngine, Ev, Ball, decodeMatch } from '../../client/src/core/scoring/index.js';
import { MatchCommandHandler, PairingSecrets, PairingInfo, RelayHost, SyncHost, SyncController, connectControllerPipe, type Ack } from '../../client/src/core/sync/index.js';

it('sustains actual WebSocket scoring across keepalive sweeps and forced network interruptions', async () => {
  const config: Config = { host: '127.0.0.1', port: 0, httpsMode: 'off', tlsCertFile: null, tlsKeyFile: null, dataDir: path.join(tmp, 'soak'), staticDir: path.join(tmp, 'static'),
    accessCode: null, allowedRtmpHosts: [], allowedOrigins: [], maxStreams: 2, maxRooms: 50, maxControllersPerRoom: 4, trustProxy: false,
    ffmpegPath: FFMPEG, videoEncoder: 'libx264', x264Preset: 'ultrafast' };
  const gateway = await startServer(config, null), base = `http://127.0.0.1:${gateway.port}`;
  const engine = new MatchEngine(DemoMatch.config()), cfg = engine.config;
  engine.apply(Ev.startInnings('start', 0, cfg.teamA.id, cfg.teamA.players[0].id, cfg.teamA.players[1].id, cfg.teamB.players[0].id));
  const secrets = PairingSecrets.generate(), host = new SyncHost(secrets, new MatchCommandHandler(() => engine));
  const relay = new RelayHost(base, 'SOAK1234', 'soak-token-abcdefghijklmnop', (pipe) => host.accept(pipe));
  let online = false, connected = 0, mirrorRuns = -1, rtt = -1;
  relay.onStatus = (value) => { online = value; };
  const acks: Ack[] = [], sent = new Map<string, number>(), latencies: number[] = [], recoveryMs: number[] = [], memory: number[] = [];
  const controller = new SyncController(PairingInfo.forQr('SOAK1234', secrets, 'Soak'), 'soak-scorer', 'Scorer', () => connectControllerPipe(base, 'SOAK1234'), {
    onState: (state) => { if (state === 'CONNECTED') connected++; },
    onAck: (ack) => { acks.push(ack); latencies.push(performance.now() - sent.get(ack.commandId)!); },
    onSnapshot: (_v, data) => { const match = decodeMatch(data); mirrorRuns = new MatchEngine(match.config, match.events).state.current!.runs; },
    onLatency: (value) => { rtt = value; },
  });
  const seconds = Number(process.env.SOAK_SECONDS ?? 45);
  const cpu = process.cpuUsage(), start = performance.now();
  try {
    relay.start(); await waitFor(() => online, 5000, 'relay online'); controller.start();
    await waitFor(() => connected === 1 && mirrorRuns === 0, 8000, 'scorer connected');
    const steps = Math.ceil(seconds * 5);
    for (let i = 0; i < steps; i++) {
      if (i === Math.floor(steps / 3) || i === Math.floor(steps * 2 / 3)) {
        const count = connected, t = performance.now(); host.disconnectAll('Injected test network failure');
        await waitFor(() => connected > count, 8000, 'automatic reconnect'); recoveryMs.push(performance.now() - t);
      }
      const commandId = `command-${i}`; sent.set(commandId, performance.now());
      controller.send(MatchCommandHandler.eventCommand(commandId, Ev.ball(`ball-${i}`, Date.now(), Ball.wide())));
      await waitFor(() => acks.length === i + 1 && mirrorRuns === i + 1, 8000, 'ack and mirrored score');
      if (i % 25 === 0) memory.push(process.memoryUsage().heapUsed);
      await sleep(200);
    }
    expect(acks.every((a) => a.status === 'APPLIED')).toBe(true);
    expect(engine.state.current!.runs).toBe(steps); expect(mirrorRuns).toBe(steps);
    expect(new Set(engine.getEvents().map((e) => e.id)).size).toBe(steps + 1);
    // A healthy peer must not be disconnected by the gateway keepalive (~30 seconds in the old code).
    expect(connected).toBe(3);
    const ordered = [...latencies].sort((a, b) => a - b), used = process.cpuUsage(cpu);
    const report = { label: 'Actual localhost WebSocket gateway; generated valid wide-delivery commands through the real scoring engine; not mobile/WAN certification',
      secondsRequested: seconds, elapsedMs: performance.now() - start, commands: steps, mirroredRuns: mirrorRuns, lost: steps - acks.length, duplicatedEvents: engine.getEvents().length - (steps + 1),
      connections: connected, injectedDisconnects: 2, recoveryMs, roundTripMs: rtt,
      ackMs: { p50: ordered[Math.floor(ordered.length * .5)], p95: ordered[Math.floor(ordered.length * .95)], max: ordered.at(-1) },
      cpuMs: (used.user + used.system) / 1000, heapSamplesBytes: memory, at: new Date().toISOString() };
    const dir = path.resolve('..', 'docs', 'performance'); fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `websocket-soak-${seconds}s.json`), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(dir, 'websocket-soak.json'), JSON.stringify(report, null, 2));
  } finally { controller.stop(); relay.stop(); host.stop(); await gateway.close(); }
}, 600000);
