import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import { DemoMatch, MatchEngine, Ball, Ev, decodeMatch } from '../src/core/scoring';
import { PairingInfo, PairingSecrets, SyncController, SyncHost, MatchCommandHandler, pipePair, FrameConnection, type Command } from '../src/core/sync';
import { SnapshotSender, SnapshotReceiver, snapshotFrames } from '../src/core/sync/snapshots';
import { Canvas2DOverlay, ImageRegistry, OverlayComposer } from '../src/core/overlay';
import { OverlayLayer } from '../src/broadcast/overlayLayer';
import { openAppDb } from '../src/data/db';
import { Repository } from '../src/data/repository';
import { LiveMatch } from '../src/app/live';
import { graphicsSettings } from '../src/core/overlay';
import { SecureStore } from '../src/data/secure';

const cleanup: (() => void)[] = [];
afterEach(() => { cleanup.splice(0).reverse().forEach((f) => f()); vi.useRealTimers(); });
const wait = async (condition: () => boolean, timeout = 8000) => {
  const end = performance.now() + timeout;
  while (!condition()) { if (performance.now() > end) throw new Error('Condition timed out'); await new Promise((r) => setTimeout(r, 2)); }
};
const started = () => {
  const e = new MatchEngine(DemoMatch.config()), c = e.config;
  e.apply(Ev.startInnings('start', 0, c.teamA.id, c.teamA.players[0].id, c.teamA.players[1].id, c.teamB.players[0].id));
  return e;
};
async function live() {
  const db = await openAppDb(`stability-${crypto.randomUUID()}`); cleanup.push(() => db.close());
  const repo = new Repository(db), engine = started();
  await repo.createMatch(engine.config, engine.getEvents());
  return { db, repo, match: new LiveMatch(engine.config, engine.getEvents(), [], repo, graphicsSettings()) };
}

it('delayed/duplicate snapshots cannot replace newer state; patch gaps require resync', () => {
  const engine = started(), base = new MatchCommandHandler(() => engine), send = new SnapshotSender(), receive = new SnapshotReceiver();
  const first = send.encode(1, base.snapshot(), 'epoch', true);
  receive.accept(first);
  engine.apply(Ev.ball('four', 0, Ball.runs(4)));
  const second = send.encode(2, base.snapshot(), 'epoch', true);
  expect(second.t).toBe('snapshot_delta');
  const data = receive.accept(second)!;
  expect(new MatchEngine(decodeMatch(data).config, decodeMatch(data).events).state.current!.runs).toBe(4);
  expect(receive.accept(first)).toBeNull(); expect(receive.accept(second)).toBeNull();
  expect(() => receive.accept({ ...second, version: 4, baseVersion: 3 })).toThrow('gap');
  receive.reset(); expect(receive.accept({ ...first, version: 0 })).not.toBeNull();
});

it('patches preserve same-ID corrections and undo', () => {
  const engine = started(), base = new MatchCommandHandler(() => engine), send = new SnapshotSender(), receive = new SnapshotReceiver();
  receive.accept(send.encode(0, base.snapshot(), 'e', true));
  engine.apply(Ev.ball('b', 0, Ball.runs(4))); receive.accept(send.encode(1, base.snapshot(), 'e', true));
  engine.replace('b', Ev.ball('b', 0, Ball.runs(2)));
  let decoded = decodeMatch(receive.accept(send.encode(2, base.snapshot(), 'e', true))!);
  expect(new MatchEngine(decoded.config, decoded.events).state.current!.runs).toBe(2);
  engine.undo(); decoded = decodeMatch(receive.accept(send.encode(3, base.snapshot(), 'e', true))!);
  expect(new MatchEngine(decoded.config, decoded.events).state.current!.runs).toBe(0);
});

it('large snapshots recover through bounded chunks without silently hitting the relay frame limit', () => {
  const engine = started();
  engine.apply(Ev.commentaryNote('large', 0, 'Test unicode اردو '.repeat(50000)));
  const frame = new SnapshotSender().encode(1, new MatchCommandHandler(() => engine).snapshot(), 'epoch', true);
  const chunks = snapshotFrames(frame, true), receiver = new SnapshotReceiver();
  expect(chunks.length).toBeGreaterThan(1);
  let result: string | null = null;
  for (const part of chunks) {
    expect(new TextEncoder().encode(JSON.stringify(part)).length).toBeLessThan(1024 * 1024);
    result = receiver.accept(part);
  }
  expect(decodeMatch(result!).events).toHaveLength(2);
  expect(() => new SnapshotReceiver().accept(chunks[1])).toThrow('gap');
});

it('durably restores queued scoring input after scorer refresh without duplicating an acknowledged ball', async () => {
  const engine = started(), secrets = PairingSecrets.generate(), host = new SyncHost(secrets, new MatchCommandHandler(() => engine));
  cleanup.push(() => host.stop());
  let saved: Command[] = [];
  const store = { load: async () => structuredClone(saved), save: async (value: Command[]) => { saved = structuredClone(value); } };
  let allow = false, acknowledgements = 0;
  const connect = async () => { if (!allow) throw new Error('Network offline'); const [a, b] = pipePair(); host.accept(a); return b; };
  const info = PairingInfo.forQr('TESTROOM', secrets, 'Test');
  const first = new SyncController(info, 'device', 'Phone', connect, {}, 6000, store); first.start();
  cleanup.push(() => first.stop());
  first.send(MatchCommandHandler.eventCommand('cmd', Ev.ball('ball', 0, Ball.runs(6))));
  await wait(() => saved.length === 1); first.stop(); allow = true;
  const second = new SyncController(info, 'device', 'Phone', connect, { onAck: () => acknowledgements++ }, 6000, store);
  cleanup.push(() => second.stop()); second.start();
  await wait(() => acknowledgements === 1 && saved.length === 0);
  expect(engine.state.current!.runs).toBe(6); expect(engine.getEvents().filter((e) => e.id === 'ball')).toHaveLength(1);
});

it('storage failure never transmits an unjournalled scoring command', async () => {
  const engine = started(), secrets = PairingSecrets.generate(), host = new SyncHost(secrets, new MatchCommandHandler(() => engine));
  cleanup.push(() => host.stop());
  let fail = false, storageError: string | null = null;
  const controller = new SyncController(PairingInfo.forQr('TESTROOM', secrets, 'Test'), 'device', 'Phone', async () => { const [a, b] = pipePair(); host.accept(a); return b; },
    { onDiagnostics: (d) => { storageError = d.storageError; } }, 6000,
    { load: async () => [], save: async () => { if (fail) throw new Error('Disk full'); } });
  cleanup.push(() => controller.stop()); controller.start(); await wait(() => controller.state === 'CONNECTED');
  fail = true; controller.send(MatchCommandHandler.eventCommand('cmd', Ev.ball('ball', 0, Ball.runs(6))));
  await wait(() => storageError != null); expect(engine.state.current!.runs).toBe(0); expect(controller.pendingCount).toBe(1);
});

it('host receipts survive refresh: duplicate undo cannot undo the next local ball', async () => {
  const { repo, match } = await live();
  match.submit(Ev.ball('b1', 0, Ball.runs(1))); match.submit(Ev.ball('b2', 0, Ball.runs(2))); await match.flush();
  const handler = new MatchCommandHandler(() => match.engine, () => match.changed());
  const cmd = MatchCommandHandler.undoCommand('undo', 'b2');
  expect((await match.remoteCommand('ROOM|undo', () => handler.handle('dev', cmd))).status).toBe('APPLIED');
  const saved = (await repo.loadMatch(match.matchId))!;
  const restored = new LiveMatch(saved.config, saved.events, saved.audit, repo, graphicsSettings());
  restored.submit(Ev.ball('local', 0, Ball.runs(4))); await restored.flush();
  const next = new MatchCommandHandler(() => restored.engine, () => restored.changed());
  expect((await restored.remoteCommand('ROOM|undo', () => next.handle('dev', cmd))).status).toBe('DUPLICATE');
  expect(restored.engine.state.current!.runs).toBe(5);
});

it('same-ID edited balls survive IndexedDB reload', async () => {
  const { repo, match } = await live();
  match.submit(Ev.ball('b', 0, Ball.runs(4))); await match.flush();
  expect(match.replace('b', Ev.ball('b', 0, Ball.runs(2))).kind).toBe('Applied'); await match.flush();
  const saved = (await repo.loadMatch(match.matchId))!;
  expect(new MatchEngine(saved.config, saved.events).state.current!.runs).toBe(2);
});

it('a failed host transaction cannot acknowledge a scoring update as committed', async () => {
  const { db, match } = await live();
  db.close();
  await expect(match.remoteCommand('ROOM|cmd', () => ({ commandId: 'cmd', status: 'APPLIED', reason: null }))).rejects.toThrow('retained for retry');
});

it('a storage retry persists the first result without applying undo or graphics again', async () => {
  const { repo, match } = await live();
  match.submit(Ev.ball('b', 0, Ball.runs(4))); await match.flush();
  const write = vi.spyOn(repo, 'persistMatch').mockRejectedValueOnce(new Error('Injected storage failure'));
  let calls = 0;
  const apply = () => { calls++; match.undo(); return { commandId: 'undo', status: 'APPLIED' as const, reason: null }; };
  await expect(match.remoteCommand('ROOM|undo', apply)).rejects.toThrow('retained for retry');
  expect(await repo.syncReceipt(match.matchId, 'ROOM|undo')).toBeUndefined();
  const beforeRetry = (await repo.loadMatch(match.matchId))!;
  expect(new MatchEngine(beforeRetry.config, beforeRetry.events).state.current!.runs).toBe(4);
  expect((await match.remoteCommand('ROOM|undo', apply)).status).toBe('APPLIED');
  expect(calls).toBe(1); expect(write).toHaveBeenCalledTimes(2);
  const afterRetry = (await repo.loadMatch(match.matchId))!;
  expect(new MatchEngine(afterRetry.config, afterRetry.events).state.current!.runs).toBe(0);
});

it('encrypted pending journal stores no plaintext commands or pairing secrets', async () => {
  const { db } = await live(), secure = new SecureStore(db);
  await secure.put('outbox', JSON.stringify([{ id: 'pending-secret-id', kind: 'event', payload: {} }]));
  expect(JSON.stringify(await db.getAll('secure'))).not.toContain('pending-secret-id');
  expect(await new SecureStore(db).get('outbox')).toContain('pending-secret-id');
});

it('rapid simultaneous controllers are serialized by the host without lost or duplicate deliveries', async () => {
  const engine = started(), secrets = PairingSecrets.generate(), host = new SyncHost(secrets, new MatchCommandHandler(() => engine)); cleanup.push(() => host.stop());
  let acks = 0;
  const controllers = ['a', 'b'].map((device) => {
    const client = new SyncController(PairingInfo.forQr('TESTROOM', secrets, 'Test'), device, device, async () => { const [a, b] = pipePair(); host.accept(a); return b; }, { onAck: (ack) => { expect(ack.status).toBe('APPLIED'); acks++; } });
    cleanup.push(() => client.stop()); client.start(); return client;
  });
  await wait(() => controllers.every((c) => c.state === 'CONNECTED'));
  for (let i = 0; i < 80; i++) for (const [n, client] of controllers.entries()) client.send(MatchCommandHandler.eventCommand(`cmd-${n}-${i}`, Ev.ball(`ball-${n}-${i}`, i, Ball.wide())));
  await wait(() => acks === 160);
  expect(engine.state.current!.runs).toBe(160); expect(engine.getEvents()).toHaveLength(161);
});

it('out-of-order or replayed signed frames fail closed', async () => {
  const [a, b] = pipePair(), send = new FrameConnection(a), receive = new FrameConnection(b);
  const key = new Uint8Array(32).fill(7); send.sessionKey = receive.sessionKey = key;
  const frames: string[] = []; a.send = (text) => { frames.push(text); };
  await send.send({ t: 'ping' }); await send.send({ t: 'ping' });
  b.deliver(frames[1]); await expect(receive.receive()).rejects.toThrow('out-of-order'); send.close(); receive.close();
});

it('static overlay cache reuses pixels, updates on scoring, and honours scheduled cards and auto-hide', () => {
  const engine = started(), composer = new OverlayComposer(); composer.update(engine.state, 0);
  const canvas = createCanvas(1280, 720), context = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const layer = new OverlayLayer(new ImageRegistry(), () => createCanvas(1280, 720) as unknown as HTMLCanvasElement);
  for (let i = 0; i < 300; i++) layer.draw(context, composer, 1280, 720, i * 33);
  expect(layer.rasterizations).toBe(1); expect(layer.cacheHits).toBe(299);
  engine.apply(Ev.ball('b', 0, Ball.runs(1))); composer.update(engine.state, 10000);
  layer.draw(context, composer, 1280, 720, 10000); expect(layer.rasterizations).toBe(2);
  composer.showCard('TOSS', 11000, 2000);
  layer.draw(context, composer, 1280, 720, 10000);
  const before = layer.rasterizations;
  layer.draw(context, composer, 1280, 720, 12000); expect(layer.rasterizations).toBe(before + 1);
  layer.draw(context, composer, 1280, 720, 14000); expect(composer.currentCard).toBeNull();
  layer.release();
});

it('canvas transforms and clips recover after a graphic throws', () => {
  const canvas = createCanvas(128, 128), g = canvas.getContext('2d'), surface = new Canvas2DOverlay(g as unknown as CanvasRenderingContext2D);
  expect(() => surface.frame(() => { surface.save(); surface.translate(70, 80); surface.clipRect(0, 0, 1, 1); throw new Error('Broken graphic'); })).toThrow('Broken graphic');
  expect(g.getTransform().e).toBe(0); expect(g.getTransform().f).toBe(0);
  g.fillStyle = '#fff'; g.fillRect(0, 0, 128, 128); expect(g.getImageData(100, 100, 1, 1).data[3]).toBe(255);
});

it('rapid manual animation cues expire instead of playing an old backlog minutes later', () => {
  const composer = new OverlayComposer(); composer.update(started().state, 0);
  for (let i = 0; i < 1000; i++) composer.trigger('SIX', '', 0);
  const canvas = createCanvas(1280, 720), surface = new Canvas2DOverlay(canvas.getContext('2d') as unknown as CanvasRenderingContext2D);
  composer.render(surface, 1280, 720, 600000);
  expect(composer.isAnimating(600000)).toBe(false);
});

it('high-frequency score revisions invalidate the cached layer without changing its output dimensions', () => {
  const engine = started(), composer = new OverlayComposer(graphicsSettings({ animations: {} }));
  const canvas = createCanvas(854, 480), context = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const layer = new OverlayLayer(new ImageRegistry(), () => createCanvas(854, 480) as unknown as HTMLCanvasElement);
  for (let i = 0; i < 120; i++) {
    engine.apply(Ev.ball(`fast-${i}`, i, Ball.wide())); composer.update(engine.state, i * 40);
    layer.draw(context, composer, 854, 480, i * 40);
    expect(composer.broadcastData!.runs).toBe(i + 1);
  }
  expect(layer.rasterizations).toBe(120); expect(canvas.width).toBe(854); expect(canvas.height).toBe(480);
  layer.release();
});

it('stopping during a pending connection does not create a late live scoring session', async () => {
  const engine = started(), secrets = PairingSecrets.generate(), host = new SyncHost(secrets, new MatchCommandHandler(() => engine));
  cleanup.push(() => host.stop());
  let resolve: ((pipe: ReturnType<typeof pipePair>[1]) => void) | null = null;
  const states: string[] = [];
  const controller = new SyncController(PairingInfo.forQr('TESTROOM', secrets, 'Test'), 'device', 'Phone', () => new Promise((r) => { resolve = r; }), { onState: (state) => states.push(state) });
  cleanup.push(() => controller.stop()); controller.start(); await wait(() => resolve != null); controller.stop();
  const [a, b] = pipePair(); host.accept(a); resolve!(b);
  await wait(() => states.includes('STOPPED'));
  await new Promise((r) => setTimeout(r, 20));
  expect(states).not.toContain('CONNECTED'); expect(host.connectedDevices).toHaveLength(0);
});

it('oversized new commands are refused visibly instead of entering an endless relay retry loop', () => {
  const secrets = PairingSecrets.generate();
  const client = new SyncController(PairingInfo.forQr('TESTROOM', secrets, 'Test'), 'device', 'Phone', async () => { throw new Error('Offline'); });
  expect(() => client.send({ id: 'large', kind: 'event', payload: { text: 'x'.repeat(1024 * 1024) } })).toThrow('frame limit');
  expect(client.pendingCount).toBe(0);
});
