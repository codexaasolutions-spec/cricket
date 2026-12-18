// Instant replay: buffer trimming/ordering, playback speed and bitmap lifecycle, rematch drafts.
import { describe, expect, it } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import 'fake-indexeddb/auto';
import { ReplayBuffer, ReplayPlayer, type ReplayFrame } from '../src/broadcast/replay';
import { Canvas2DOverlay, OverlayComposer } from '../src/core/overlay';
import { DemoMatch } from '../src/core/scoring';

const frame = (t: number): ReplayFrame => ({ t, blob: new Blob([new Uint8Array(100)]) });
const frames = (n: number, stepMs = 50, from = 0) => Array.from({ length: n }, (_, i) => frame(from + i * stepMs));

describe('ReplayBuffer', () => {
  it('keeps only maxSeconds, in time order even when encodes finish out of order', () => {
    const b = new ReplayBuffer(2);
    for (const f of frames(100, 50)) b.push(f); // 5 s of video
    expect(b.seconds).toBeLessThanOrEqual(2);
    expect(b.seconds).toBeGreaterThan(1.9);
    b.push(frame(4960)); // late arrival goes in the right place
    const t = b.last(10).map((f) => f.t);
    expect([...t].sort((x, y) => x - y)).toEqual(t);
  });
  it('last(n) returns the newest n seconds', () => {
    const b = new ReplayBuffer(12);
    for (const f of frames(200, 50)) b.push(f); // 10 s
    const l = b.last(3);
    expect((l[l.length - 1].t - l[0].t) / 1000).toBeLessThanOrEqual(3);
    expect(l.length).toBeGreaterThan(55);
  });
  it('stays small: 12 s at 20 fps is at most 240 frames', () => {
    const b = new ReplayBuffer(12, 20);
    for (const f of frames(1000, 50)) b.push(f);
    expect(b.size).toBeLessThanOrEqual(241);
  });
});

describe('ReplayPlayer', () => {
  const fake = () => ({ close() { (this as { closed: boolean }).closed = true; }, closed: false, width: 4, height: 4 } as unknown as ImageBitmap & { closed: boolean });
  // A stub context: the real canvas only accepts real images, the lifecycle is what is under test.
  const ctx = () => ({ drawImage() {}, fillRect() {}, fillStyle: '' }) as unknown as CanvasRenderingContext2D;

  it('plays at the requested speed and finishes exactly when the source runs out', () => {
    const src = frames(41, 50); // 2 s of source
    const normal = new ReplayPlayer(src, 1, 1000, async () => fake());
    const slow = new ReplayPlayer(src, 0.5, 1000, async () => fake());
    expect(normal.lengthMs).toBe(2000);
    expect(slow.lengthMs).toBe(4000);
    expect(normal.indexAt(1000)).toBe(0);
    expect(normal.indexAt(2000)).toBe(20); // 1 s in → source 1 s
    expect(slow.indexAt(2000)).toBe(10); // 1 s in → source 0.5 s
    const g = ctx();
    expect(normal.draw(g, 64, 36, 1500)).toBe(true);
    expect(normal.draw(g, 64, 36, 3001)).toBe(false);
    expect(normal.active).toBe(false);
  });

  it('decodes only a short look-ahead window and closes every bitmap it created', async () => {
    const made: (ImageBitmap & { closed: boolean })[] = [];
    const p = new ReplayPlayer(frames(200, 50), 1, 0, async () => { const b = fake(); made.push(b); return b; });
    const g = ctx();
    let peak = 0;
    for (let now = 0; now < 9000; now += 33) {
      p.draw(g, 64, 36, now);
      await Promise.resolve(); await Promise.resolve();
      peak = Math.max(peak, p.heldBitmaps);
    }
    expect(peak).toBeLessThanOrEqual(10);
    p.finish();
    await Promise.resolve();
    expect(made.length).toBeGreaterThan(100);
    expect(made.every((b) => b.closed)).toBe(true);
  });

  it('never draws a closed bitmap while newer frames are still decoding', async () => {
    let n = 0;
    const p = new ReplayPlayer(frames(100, 50), 1, 0, async () => { const b = fake(); if (n++ > 0) await new Promise((r) => setTimeout(r, 400)); return b; });
    const g = { drawImage: (bm: { closed: boolean }) => { expect(bm.closed).toBe(false); }, fillRect() {}, fillStyle: '' } as unknown as CanvasRenderingContext2D;
    for (let now = 0; now < 1500; now += 33) { p.draw(g, 64, 36, now); await new Promise((r) => setTimeout(r, 5)); }
    p.finish();
  });
});

describe('Replay tag and rematch', () => {
  it('REPLAY tag animates in, holds still, and animates out', () => {
    const composer = new OverlayComposer();
    composer.update(DemoMatch.play(7, DemoMatch.config(), 87).state, 0);
    composer.setReplay(true, 1000, true);
    expect(composer.isAnimating(1100)).toBe(true);
    expect(composer.isAnimating(2000)).toBe(false);
    const ov = new Canvas2DOverlay(createCanvas(960, 540).getContext('2d') as unknown as CanvasRenderingContext2D);
    const texts: string[] = [];
    const orig = ov.drawText.bind(ov);
    ov.drawText = (t, ...a) => { texts.push(t); orig(t, ...a as [number, number, number, number]); };
    composer.render(ov, 960, 540, 2000);
    expect(texts.some((t) => t.includes('SLOW MOTION'))).toBe(true);
    composer.setReplay(false, 3000);
    expect(composer.isAnimating(3100)).toBe(true);
  });
});
