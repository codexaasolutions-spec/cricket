// Verifies the broadcast motion fixes: frame cadence, whole-pixel motion, duplicate cues and card sequencing.
import { describe, expect, it } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import { FramePacer } from '../src/broadcast/framePacer';
import { Canvas2DOverlay, OverlayComposer, CARD_OUT_MS, animationSettings, defaultAnimations, graphicsSettings } from '../src/core/overlay';
import { DemoMatch } from '../src/core/scoring';

/** Deterministic jitter in [-j, +j] ms. */
function jitterSource(seed: number, j: number) {
  let s = seed;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return (s / 0xffffffff) * 2 * j - j; };
}

/** Timer fires nominally every `period` ms but each firing lands up to ±jitter ms early/late. */
function simulate(fps: number, seconds: number, jitter: number, pollMs: number, shouldDraw: (now: number) => boolean) {
  const rnd = jitterSource(7, jitter);
  const draws: number[] = [];
  let last = 0;
  for (let k = 1; k * pollMs < seconds * 1000; k++) {
    const t = Math.max(last + 0.1, k * pollMs + rnd());
    last = t;
    if (shouldDraw(t)) draws.push(t);
  }
  const gaps = draws.slice(1).map((t, i) => t - draws[i]);
  return { draws, gaps, maxGap: Math.max(...gaps), over1_5: gaps.filter((g) => g > 1.5 * (1000 / fps)).length };
}

describe('Frame pacing', () => {
  it('old once-per-frame gate drops frames under timer jitter (reproduces the judder)', () => {
    const fps = 30, interval = 1000 / fps;
    let lastDraw = 0;
    const legacy = (now: number) => {
      if (now - lastDraw < interval - 2) return false;
      lastDraw = now - ((now - lastDraw) % interval);
      return true;
    };
    const r = simulate(fps, 20, 6, interval, legacy);
    expect(r.over1_5).toBeGreaterThan(5); // frames of double length: visible stutter
  });

  it('FramePacer keeps an even cadence under the same jitter', () => {
    for (const fps of [24, 25, 30, 60]) {
      const pacer = new FramePacer(fps);
      const interval = 1000 / fps;
      // ±6 ms timer jitter up to 30 fps; at 60 fps a 16.7 ms frame cannot absorb that much, so use ±2 ms.
      const r = simulate(fps, 20, fps >= 60 ? 2 : 6, pacer.pollMs, (now) => pacer.due(now));
      expect(r.over1_5, `${fps}fps`).toBe(0);
      expect(r.maxGap).toBeLessThan(interval + 2 * pacer.pollMs + 12);
      // Average rate is exact: no systematic drift or lost frames.
      expect(r.draws.length / 20).toBeGreaterThan(fps * 0.985);
      expect(r.draws.length / 20).toBeLessThan(fps * 1.015);
    }
  });

  it('resynchronises after a stall instead of bursting frames', () => {
    const pacer = new FramePacer(30);
    expect(pacer.due(1000)).toBe(true);
    expect(pacer.due(1010)).toBe(false);
    expect(pacer.due(2500)).toBe(true); // 1.5 s stall
    expect(pacer.due(2501)).toBe(false); // no catch-up burst
    expect(pacer.due(2500 + 34)).toBe(true);
  });

  it('adapts the poll rate when the frame rate changes', () => {
    const pacer = new FramePacer(30);
    expect(pacer.pollMs).toBe(8);
    pacer.setFps(60);
    expect(pacer.pollMs).toBe(4);
    pacer.setFps(15);
    expect(pacer.pollMs).toBe(8);
  });
});

describe('Whole-pixel motion', () => {
  it('translate snaps to device pixels so a sliding graphic is rasterised identically every frame', () => {
    const cv = createCanvas(200, 100);
    const g = cv.getContext('2d') as unknown as CanvasRenderingContext2D;
    const o = new Canvas2DOverlay(g);
    o.save(); o.translate(10.4, 5.6);
    expect(g.getTransform().e).toBe(10); expect(g.getTransform().f).toBe(6);
    o.translate(0.4, 0.4); // sub-pixel step accumulates against the absolute position, never drifts
    expect(g.getTransform().e).toBe(10);
    o.translate(0.7, 0);
    expect(g.getTransform().e).toBe(11);
    o.restore();
  });

  it('snaps relative to the scaled output (720p output of a 1080p design)', () => {
    const cv = createCanvas(200, 100);
    const g = cv.getContext('2d') as unknown as CanvasRenderingContext2D;
    const o = new Canvas2DOverlay(g);
    o.scale(2 / 3, 2 / 3);
    o.translate(-100.3, 0);
    const e = g.getTransform().e; // canvas matrices are float32: allow representation error, not a visible offset
    expect(Math.abs(e - Math.round(e))).toBeLessThan(1e-4);
  });

  it('identical text rasterises to identical pixels at sub-pixel offsets that round to the same pixel', () => {
    const render = (dx: number) => {
      const cv = createCanvas(300, 80);
      const g = cv.getContext('2d') as unknown as CanvasRenderingContext2D;
      const o = new Canvas2DOverlay(g);
      o.translate(dx, 0);
      o.drawText('SIX', 20, 50, 40, 0xffffffff, 'BLACK');
      return Buffer.from((cv as unknown as { data(): Buffer }).data());
    };
    expect(render(30.2).equals(render(29.8))).toBe(true);
  });
});

describe('Cue and card orchestration', () => {
  const demo = () => DemoMatch.play(7, DemoMatch.config(), 87).state;

  it('a double-tapped manual cue plays once; a different cue still queues', () => {
    const composer = new OverlayComposer();
    composer.update(demo(), 0);
    composer.trigger('FOUR', 'Sample', 100);
    composer.trigger('FOUR', 'Sample', 120);
    composer.trigger('SIX', 'Sample', 130);
    const v = composer.version;
    composer.render(new Canvas2DOverlay(createCanvas(320, 180).getContext('2d') as unknown as CanvasRenderingContext2D), 320, 180, 200);
    expect(v).toBeGreaterThan(0);
    const queued = (composer as unknown as { queue: unknown[]; current: unknown }).queue.length + ((composer as unknown as { current: unknown }).current ? 1 : 0);
    expect(queued).toBe(2);
  });

  it('switching cards plays the old one out first and never pops', () => {
    const composer = new OverlayComposer();
    composer.update(demo(), 0);
    composer.showCard('TARGET', 1000);
    composer.showCard('TIMEOUT', 2000);
    expect(composer.currentCard).toBe('TIMEOUT'); // operator intent is reflected immediately
    const internal = composer as unknown as { card: { type: string; hidingFrom: number | null } | null };
    expect(internal.card?.type).toBe('TARGET'); // …but the old card is still on screen, leaving
    expect(internal.card?.hidingFrom).toBe(2000);
    const cv = createCanvas(320, 180).getContext('2d') as unknown as CanvasRenderingContext2D;
    const surface = new Canvas2DOverlay(cv);
    composer.render(surface, 320, 180, 2000 + CARD_OUT_MS / 2);
    expect(internal.card?.type).toBe('TARGET');
    composer.render(surface, 320, 180, 2000 + CARD_OUT_MS + 1);
    expect(internal.card?.type).toBe('TIMEOUT');
    expect(composer.isAnimating(2000 + CARD_OUT_MS + 100)).toBe(true); // entering
    expect(composer.isAnimating(2000 + CARD_OUT_MS + 2000)).toBe(false); // holds still: no redraw needed
  });

  it('hide cancels a pending card and the latest of several rapid requests wins', () => {
    const composer = new OverlayComposer();
    composer.update(demo(), 0);
    composer.showCard('TARGET', 1000);
    composer.showCard('TIMEOUT', 1100);
    composer.showCard('OFFICIALS', 1150);
    expect(composer.currentCard).toBe('OFFICIALS');
    composer.hideCard(1200);
    expect(composer.currentCard).toBe('TARGET'); // only the leaving card remains
    const surface = new Canvas2DOverlay(createCanvas(320, 180).getContext('2d') as unknown as CanvasRenderingContext2D);
    composer.render(surface, 320, 180, 1200 + CARD_OUT_MS + 5);
    expect(composer.currentCard).toBeNull();
  });
});

describe('Staged sting', () => {
  it('reveals in stages, is stable once settled, and every frame renders without error', () => {
    const composer = new OverlayComposer();
    composer.update(DemoMatch.play(7, DemoMatch.config(), 87).state, 0);
    composer.trigger('SIX', 'Sample  64 (41)', 0);
    const count = (t: number) => {
      const cv = createCanvas(960, 540);
      const g = cv.getContext('2d') as unknown as CanvasRenderingContext2D;
      composer.render(new Canvas2DOverlay(g), 960, 540, t);
      const d = (g as unknown as { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } }).getImageData(0, 0, 960, 540).data;
      let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 8) n++;
      return { n, key: Buffer.from(d).toString('base64').length };
    };
    const early = count(10).n, mid = count(900).n, settledA = count(1500), settledB = count(1700);
    expect(mid).toBeGreaterThan(early);
    expect(settledA.n).toBe(settledB.n); // nothing drifts while the sting holds
  });
});

describe('Text is never scaled while a graphic moves', () => {
  it('every scale() call is identical across the frames of an entrance, for every enter motion', () => {
    for (const motion of ['SLIDE', 'WIPE', 'ZOOM', 'FADE'] as const) {
      for (const type of ['FOUR', 'SIX', 'WICKET', 'FIFTY', 'END_OF_OVER'] as const) {
        const calls = (t: number) => {
          const composer = new OverlayComposer({ ...graphicsSettings(), animations: { ...defaultAnimations(), [type]: animationSettings({ enter: motion, durationMs: 3600 }) } });
          composer.update(DemoMatch.play(7, DemoMatch.config(), 87).state, 0);
          composer.trigger(type, 'Sample  64 (41)', 0);
          const surface = new Canvas2DOverlay(createCanvas(960, 540).getContext('2d') as unknown as CanvasRenderingContext2D);
          const seen: string[] = [];
          const orig = surface.scale.bind(surface);
          surface.scale = (sx, sy, px, py) => { seen.push(`${sx.toFixed(4)},${sy.toFixed(4)}`); orig(sx, sy, px, py); };
          composer.render(surface, 960, 540, 1);
          seen.length = 0;
          composer.render(surface, 960, 540, t);
          return seen.join('|');
        };
        expect(calls(150), `${motion}/${type}`).toBe(calls(420));
      }
    }
  });
});
