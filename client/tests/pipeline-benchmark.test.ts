import { expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createCanvas } from '@napi-rs/canvas';
import { DemoMatch, Ev, Ball, MatchEngine, decodeMatch } from '../src/core/scoring';
import { MatchCommandHandler, PairingSecrets, PairingInfo, SyncController, SyncHost, pipePair } from '../src/core/sync';
import { Canvas2DOverlay, ImageRegistry, OverlayComposer } from '../src/core/overlay';
import { OverlayLayer } from '../src/broadcast/overlayLayer';

const waitFor = async (condition: () => boolean) => {
  const end = performance.now() + 20000;
  while (!condition()) { if (performance.now() > end) throw new Error('Benchmark timed out'); await new Promise((r) => setTimeout(r, 1)); }
};
const quantile = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * q))];

it('measures authenticated scoring pipeline with labelled local test commands', async () => {
  const engine = new MatchEngine(DemoMatch.config());
  const cfg = engine.config;
  engine.apply(Ev.startInnings('start', 0, cfg.teamA.id, cfg.teamA.players[0].id, cfg.teamA.players[1].id, cfg.teamB.players[0].id));
  for (let i = 0; i < 400; i++) engine.apply(Ev.commentaryNote(`history-${i}`, i, 'Local benchmark history'));
  const composer = new OverlayComposer(); composer.update(engine.state);
  const secrets = PairingSecrets.generate();
  let host: SyncHost;
  const handler = new MatchCommandHandler(() => engine, () => { composer.update(engine.state); host.publishSnapshot(); });
  host = new SyncHost(secrets, handler);
  let bytes = 0, snapshots = 0, acks = 0, receivedRuns = -1;
  const sent = new Map<string, number>(), latency: number[] = [], mirrorLatency: number[] = [];
  const client = new SyncController(PairingInfo.forQr('BENCH123', secrets, 'Benchmark'), 'bench', 'Bench', async () => {
    const [a, b] = pipePair(); const send = a.send;
    a.send = (text) => { bytes += Buffer.byteLength(text); send(text); };
    host.accept(a); return b;
  }, {
    onAck: (ack) => { expect(ack.status).toBe('APPLIED'); acks++; latency.push(performance.now() - sent.get(ack.commandId)!); },
    onSnapshot: (_v, data) => {
      snapshots++; const decoded = decodeMatch(data); const mirror = new MatchEngine(decoded.config, decoded.events);
      const runs = mirror.state.current!.runs;
      if (runs > 0 && runs !== receivedRuns) mirrorLatency.push(performance.now() - sent.get(`command-${runs - 1}`)!);
      receivedRuns = runs;
    },
  });
  const cpu = process.cpuUsage(), heap = process.memoryUsage().heapUsed, start = performance.now();
  try {
    client.start(); await waitFor(() => receivedRuns === 0);
    const bytesBefore = bytes, snapshotsBefore = snapshots;
    for (let i = 0; i < 100; i++) {
      sent.set(`command-${i}`, performance.now());
      client.send(MatchCommandHandler.eventCommand(`command-${i}`, Ev.ball(`ball-${i}`, i, Ball.wide())));
      // Measure steady-state commit latency; fault/burst workloads are separate tests.
      await waitFor(() => acks === i + 1 && receivedRuns === i + 1);
    }
    const canvas = createCanvas(1280, 720), surface = new Canvas2DOverlay(canvas.getContext('2d') as unknown as CanvasRenderingContext2D);
    const layer = new OverlayLayer(new ImageRegistry(), () => createCanvas(1280, 720) as unknown as HTMLCanvasElement);
    composer.clearAnimations();
    const render: number[] = [];
    for (let i = 0; i < 300; i++) {
      canvas.getContext('2d').clearRect(0, 0, 1280, 720);
      const t = performance.now();
      if (process.env.RENDER_CACHE === '0') composer.render(surface, 1280, 720, 100000 + i * 33.333);
      else layer.draw(canvas.getContext('2d') as unknown as CanvasRenderingContext2D, composer, 1280, 720, 100000 + i * 33.333);
      render.push(performance.now() - t);
    }
    const elapsed = performance.now() - start, cpuUsed = process.cpuUsage(cpu);
    const result = { label: 'Local in-memory HMAC transport; real MatchEngine; 400 historical notes + 100 wide deliveries; synthetic render, not a phone/WAN measurement',
      commands: acks, deliveredRuns: receivedRuns, signedHostBytes: bytes - bytesBefore, snapshots: snapshots - snapshotsBefore,
      ackMs: { p50: quantile(latency, .5), p95: quantile(latency, .95), max: Math.max(...latency) },
      mirrorMs: { p50: quantile(mirrorLatency, .5), p95: quantile(mirrorLatency, .95), max: Math.max(...mirrorLatency) },
      renderMs: { p50: quantile(render, .5), p95: quantile(render, .95) }, rasterizations: layer.rasterizations, cacheHits: layer.cacheHits, elapsedMs: elapsed,
      cpuMs: (cpuUsed.user + cpuUsed.system) / 1000, heapDeltaBytes: process.memoryUsage().heapUsed - heap,
      at: new Date().toISOString() };
    const dir = path.resolve('..', 'docs', 'performance'); mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${process.env.BENCH_LABEL ?? 'latest'}.json`), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result)); expect(receivedRuns).toBe(100); expect(acks).toBe(100);
  } finally { client.stop(); host.stop(); }
}, 60000);
