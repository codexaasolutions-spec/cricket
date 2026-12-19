// Replay archive and deck: which video belongs to a ball, what is deleted first, zoom limits and playback position.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { ballWindow, planPrune, type GopRef, type ReplayArchive } from '../src/broadcast/replayArchive';
import { ReplayDeck, clampView } from '../src/broadcast/replayDeck';

const gops = (n: number, from = 0): GopRef[] => Array.from({ length: n }, (_, i) => ({ t0: from + i * 1000, t1: from + i * 1000 + 967, bytes: 100 }));

describe('ballWindow', () => {
  it('covers the delivery before the scorer tapped', () => {
    expect(ballWindow(60_000, null)).toEqual({ from: 48_000, to: 61_500 });
    expect(ballWindow(60_000, 20_000)).toEqual({ from: 48_000, to: 61_500 });
  });
  it('does not start inside the previous ball', () => expect(ballWindow(60_000, 52_000).from).toBe(52_000));
  it('two taps in a row still show the play, not a fraction of a second', () => expect(ballWindow(60_000, 59_000).from).toBe(48_000));
});

describe('planPrune', () => {
  const now = 1_000_000;
  it('removes pictures between balls before balls, oldest first', () => {
    const out = planPrune(gops(30), [{ from: 0, to: 9500 }], 500, now);
    expect(out.map((g) => g.t0)).toEqual([10_000, 11_000, 12_000, 13_000, 14_000]);
  });
  it('never removes the last two minutes', () => {
    const out = planPrune(gops(200, now - 200_000), [], 1e9, now);
    expect(Math.max(...out.map((g) => g.t1))).toBeLessThan(now - 120_000);
  });
});

describe('clampView', () => {
  it('never shows anything outside the picture', () => {
    expect(clampView(0.5, 0.9, 0.1)).toEqual({ zoom: 1, cx: 0.5, cy: 0.5 });
    expect(clampView(4, 0, 1)).toEqual({ zoom: 4, cx: 0.125, cy: 0.875 });
    expect(clampView(99, 0.5, 0.5).zoom).toBe(8);
  });
});

describe('ReplayDeck', () => {
  /** Archive with picture times only; a fake decoder answers at once. */
  const list = [...gops(10, 10_000), ...gops(10, 40_000)];
  const archive = {
    range: { from: 10_000, to: 49_967 }, count: list.length, ref: (i: number) => list[i] ?? null,
    indexAt: (t: number) => { let i = -1; while (list[i + 1]?.t0 <= t) i++; return i; },
    read: async (t0: number) => ({ codec: 'vp8', width: 2, height: 2, data: new Uint8Array(30), frames: Array.from({ length: 30 }, (_, i) => ({ t: t0 + (i * 100) / 3, offset: i, size: 1 })) }),
  } as unknown as ReplayArchive;
  let open = 0;
  class FakeDecoder {
    state = 'unconfigured'; decodeQueueSize = 0;
    constructor(private readonly o: { output: (f: unknown) => void }) {}
    configure() { this.state = 'configured'; }
    reset() { this.state = 'unconfigured'; }
    close() { this.state = 'closed'; }
    async flush() { /* nothing is held back */ }
    decode(c: { timestamp: number }) { open++; let closed = false; this.o.output({ timestamp: c.timestamp, displayWidth: 2, displayHeight: 2, close() { if (!closed) { closed = true; open--; } } }); }
  }
  let now = 0, drawn: number[] = [];
  const g = { save() {}, restore() {}, drawImage: (f: { timestamp: number }) => { drawn.push(Math.round(f.timestamp / 1000)); } } as unknown as CanvasRenderingContext2D;
  const run = async (deck: ReplayDeck, ms: number) => { for (let e = now + ms; now < e; now += 33.333) { deck.draw(g, 2, 2, now); await new Promise((r) => setImmediate(r)); } };
  beforeEach(() => {
    now = 0; drawn = []; open = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('VideoDecoder', FakeDecoder);
    vi.stubGlobal('EncodedVideoChunk', class { timestamp: number; constructor(i: { timestamp: number }) { this.timestamp = i.timestamp; } });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('plays every picture once at normal speed and goes back to live by itself', async () => {
    const air: boolean[] = [];
    const deck = new ReplayDeck(archive, (on) => air.push(on));
    expect(deck.playOnAir({ from: 12_000, to: 14_000 }, 'x', 1)).toBe(true);
    await run(deck, 2300);
    expect(air.at(-1)).toBe(false);
    const seen = [...new Set(drawn)];
    expect(seen.length).toBeGreaterThan(57);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
    deck.close();
    expect(open).toBe(0);
  });

  it('slow motion takes longer; frames can be stepped both ways across groups', async () => {
    const deck = new ReplayDeck(archive, () => undefined);
    deck.open({ from: 12_000, to: 14_000 }, 'x');
    deck.setSpeed(0.25);
    await run(deck, 1000);
    expect(deck.pos).toBeGreaterThan(12_150);
    expect(deck.pos).toBeLessThan(12_300);
    deck.seek(13_000);
    await deck.step(-1);
    expect(Math.round(deck.pos)).toBe(12_967);
    await deck.step(1); await deck.step(1);
    expect(Math.round(deck.pos)).toBe(13_033);
    await run(deck, 200);
    expect(drawn.at(-1)).toBe(13_033);
    deck.close();
    expect(open).toBe(0);
  });

  it('jumps over the time when the camera was off', async () => {
    const deck = new ReplayDeck(archive, () => undefined);
    deck.open({ from: 19_500, to: 41_000 }, 'x');
    await run(deck, 1200);
    expect(deck.pos).toBeGreaterThan(40_000);
    deck.close();
  });

  it('a range without video is refused', () => {
    const deck = new ReplayDeck(archive, () => undefined);
    expect(deck.open({ from: 0, to: 5000 }, 'x')).toBe(false);
  });
});
