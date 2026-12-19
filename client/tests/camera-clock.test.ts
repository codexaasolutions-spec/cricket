import { describe, expect, it } from 'vitest';
import { CameraClock } from '../src/broadcast/framePacer';
import { FrameTimes } from '../src/broadcast/outputTrack';

/** Feeds `seconds` of camera frames with late callbacks; returns the indices that went on air. */
function run(clock: CameraClock, fps: number, limit: number, seconds = 8, start = 0) {
  const shown: number[] = [];
  for (let i = 0; i < fps * seconds; i++) if (clock.frame(start + (i * 1000) / fps + (i % 3) * 7, limit)) shown.push(i);
  return shown;
}
const gaps = (a: number[]) => new Set(a.slice(1).map((v, i) => v - a[i]));

describe('CameraClock', () => {
  it('sends every camera frame exactly once at the usual rates', () => {
    for (const fps of [24, 25, 30]) {
      const clock = new CameraClock();
      expect(gaps(run(clock, fps, 30))).toEqual(new Set([1]));
      expect(clock.outputFps(30)).toBe(fps);
      expect(clock.streamFps(30)).toBe(fps);
    }
  });

  it('keeps even gaps when the preset wants fewer frames than the camera gives', () => {
    const clock = new CameraClock();
    run(clock, 60, 30, 4);
    expect(gaps(run(clock, 60, 30, 4, 4000))).toEqual(new Set([2]));
    expect(clock.outputFps(30)).toBe(30);
    expect(gaps(run(new CameraClock(), 30, 15))).toEqual(new Set([2]));
  });

  it('low light slowing the camera does not lower the rate announced to the encoder', () => {
    const clock = new CameraClock();
    run(clock, 15, 30);
    expect(clock.outputFps(30)).toBe(15);
    expect(clock.streamFps(30)).toBe(30);
  });

  it('reports a stalled camera so the timer can take over', () => {
    const clock = new CameraClock();
    expect(clock.alive(0)).toBe(false);
    clock.frame(1000, 30);
    expect(clock.alive(1100)).toBe(true);
    expect(clock.alive(1300)).toBe(false);
  });
});

describe('FrameTimes', () => {
  const FAR = 9e11; // camera clocks do not start with the page

  it('keeps the camera spacing when compositing is late', () => {
    const times = new FrameTimes();
    const out = Array.from({ length: 300 }, (_, i) => times.next(i * 33.333 + (i % 4) * 12, FAR + i * 33_333));
    for (let i = 60; i < 300; i++) expect(Math.abs(out[i] - out[i - 1] - 33_333)).toBeLessThan(1500);
  });

  it('does not jump when the first pictures come from the timer', () => {
    const times = new FrameTimes();
    for (let i = 0; i < 10; i++) times.next(5000 + i * 33, null);
    const before = times.next(5330, null);
    expect(Math.abs(times.next(5363, FAR) - before - 33_000)).toBeLessThan(2000);
  });

  it('stays on page time and monotonic across a camera switch to another clock', () => {
    const times = new FrameTimes();
    let last = -Infinity;
    for (let i = 0; i < 300; i++) {
      const now = i * 33.333;
      const t = times.next(now, (i < 150 ? FAR : 5e9) + i * 33_333);
      expect(t).toBeGreaterThan(last);
      expect(Math.abs(t - now * 1000)).toBeLessThan(5000);
      last = t;
    }
  });
});
