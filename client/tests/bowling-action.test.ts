// Elbow extension: checked against a simulated 3D bowling arm whose true extension is known.
import { describe, expect, it } from 'vitest';
import { MIN_FRAMES, elbowBend, guessMoments, measure } from '../src/core/bowling/action';
import { simulate } from './bowling-sim';

const errors = (extension: number, views: 1 | 2, noisePx = 1.5, fps = 240) => Array.from({ length: 60 }, (_, i) => {
  const m = simulate({ bend0: extension + 5 + (i % 20), extension, fps, seed: (i + 1) * 7919, noisePx });
  return measure(m.side, views === 2 ? m.front : null)!;
});

describe('bowling action', () => {
  it('reads the bend of a drawn arm', () => {
    const arm = (wrist: { x: number; y: number }) => elbowBend({ t: 0, shoulder: { x: 0, y: 0 }, elbow: { x: 0, y: -10 }, wrist, checked: true });
    expect(arm({ x: 0, y: -20 })).toBeCloseTo(0);
    expect(arm({ x: 10, y: -10 })).toBeCloseTo(90);
  });

  it('two cameras: the true value lies inside the stated range in at least 95 % of deliveries', { timeout: 60_000 }, () => {
    for (const ext of [0, 10, 15, 25]) for (const px of [1.5, 3]) {
      const r = errors(ext, 2, px);
      expect(r.filter((m) => Math.abs(m.extension - ext) <= m.uncertainty).length / r.length).toBeGreaterThanOrEqual(0.95);
    }
  });

  it('two cameras: never calls a legal arm suspect nor a clear throw legal', { timeout: 60_000 }, () => {
    for (const ext of [0, 10, 14]) expect(errors(ext, 2).some((m) => m.verdict === 'SUSPECT')).toBe(false);
    for (const ext of [20, 30]) expect(errors(ext, 2).some((m) => m.verdict === 'WITHIN')).toBe(false);
    expect(errors(0, 2).filter((m) => m.verdict === 'WITHIN').length).toBeGreaterThan(50);
    expect(errors(30, 2).filter((m) => m.verdict === 'SUSPECT').length).toBeGreaterThan(40);
  });

  it('one camera never clears a bowler', () => {
    for (const ext of [0, 25]) expect(errors(ext, 1).some((m) => m.verdict === 'WITHIN')).toBe(false);
  });

  it('a constant bend is legal, however large', () => {
    const m = simulate({ bend0: 35, extension: 0, fps: 240, seed: 5, noisePx: 1 });
    expect(measure(m.side, m.front)!.verdict).toBe('WITHIN');
  });

  it('refuses normal 30 fps video', () => {
    const m = simulate({ bend0: 30, extension: 20, fps: 30, seed: 5, noisePx: 1 });
    expect(m.side.release - m.side.horizontal + 1).toBeLessThan(MIN_FRAMES);
    expect(measure(m.side, m.front)).toBeNull();
  });

  it('one badly placed picture hardly changes the result', () => {
    const m = simulate({ bend0: 20, extension: 10, fps: 240, seed: 9, noisePx: 1 });
    const frames = m.side.frames.map((f, i) => (i === m.side.horizontal + 10 ? { ...f, wrist: { x: f.wrist.x + 60, y: f.wrist.y + 40 } } : f));
    expect(Math.abs(measure({ ...m.side, frames }, m.front)!.extension - measure(m.side, m.front)!.extension)).toBeLessThan(2);
  });

  it('guesses the two moments close to the true ones', () => {
    const m = simulate({ bend0: 10, extension: 5, fps: 240, seed: 3, noisePx: 1 });
    const g = guessMoments(m.side.frames);
    expect(Math.abs(g.horizontal - m.side.horizontal)).toBeLessThanOrEqual(2);
    expect(Math.abs(g.release - m.side.release)).toBeLessThanOrEqual(5);
  });
});
