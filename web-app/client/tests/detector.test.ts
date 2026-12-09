// Port of BoundaryDetectorTest.kt — synthetic-video tests. They prove the pipeline works on generated
// frames; they say NOTHING about accuracy on real cricket footage.
import { describe, expect, it } from 'vitest';
import { JavaRandom } from '../src/core/javaRandom';
import { BoundaryDetector, ClipBuffer, Evaluation, LumaFrame, detectorConfig, parseZones, formatZones, type Suggestion, type Zone } from '../src/core/ai/detector';

const w = 192, h = 108;
const zones: Zone[] = [{ left: 0.88, top: 0.05, right: 1, bottom: 0.95 }, { left: 0, top: 0.05, right: 0.12, bottom: 0.95 }];
type Pos = [number, number] | null;

class Scene {
  rnd: JavaRandom;
  bg: Uint8Array;
  constructor(seed: number) {
    this.rnd = new JavaRandom(seed);
    this.bg = new Uint8Array(w * h);
    for (let i = 0; i < this.bg.length; i++) this.bg[i] = 90 + this.rnd.nextInt(30);
  }
  frame(t: number, draw: (d: Uint8Array) => void) {
    const d = new Uint8Array(w * h);
    for (let i = 0; i < d.length; i++) d[i] = Math.max(0, Math.min(255, this.bg[i] + this.rnd.nextInt(13) - 6));
    draw(d);
    return new LumaFrame(w, h, d, t);
  }
  rect(d: Uint8Array, cx: number, cy: number, rw: number, rh: number, v: number) {
    const hw = Math.trunc(rw / 2), hh = Math.trunc(rh / 2);
    for (let y = Math.trunc(cy - hh); y <= Math.trunc(cy + hh); y++) for (let x = Math.trunc(cx - hw); x <= Math.trunc(cx + hw); x++)
      if (x >= 0 && x < w && y >= 0 && y < h) d[y * w + x] = v;
  }
}

function run(seed: number, frames: number, ball: ((i: number) => Pos) | null, fielder: ((i: number) => Pos) | null = null,
  detector = new BoundaryDetector(detectorConfig({ zones }))): Suggestion[] {
  const scene = new Scene(seed);
  const out: Suggestion[] = [];
  for (let i = 0; i < frames; i++) {
    const f = scene.frame(i * 33, (d) => {
      const fp = fielder?.(i); if (fp) scene.rect(d, fp[0], fp[1], 7, 16, 40);
      const bp = ball?.(i); if (bp) scene.rect(d, bp[0], bp[1], 2, 2, 250);
    });
    const s = detector.process(f);
    if (s) out.push(s);
  }
  return out;
}

describe('BoundaryDetector (synthetic)', () => {
  it('ball crossing into boundary zone is suggested', () => {
    const s = run(1, 60, (i) => (i >= 5 && i <= 40 ? [60 + (i - 5) * 4.2, 60 - (i - 5) * 0.8] : null));
    expect(s.length).toBe(1);
    expect(s[0].confidence).toBeGreaterThanOrEqual(0.6);
    expect(s[0].type).toBe('POSSIBLE_BOUNDARY');
  });

  it('noise only produces nothing', () => { expect(run(2, 150, null)).toEqual([]); });

  it('slow fielder walking into zone is ignored', () => {
    expect(run(3, 150, null, (i) => [140 + i * 0.4, 60])).toEqual([]);
  });

  it('ball that stops short of the zone is ignored', () => {
    expect(run(4, 60, (i) => (i >= 5 && i <= 30 ? [50 + (i - 5) * 3, 50] : null))).toEqual([]);
  });

  it('camera shake resets tracking', () => {
    const scene = new Scene(5);
    const det = new BoundaryDetector(detectorConfig({ zones }));
    const got: Suggestion[] = [];
    for (let i = 0; i < 40; i++) {
      const shift = i % 2 === 0 ? 0 : 40;
      const s = det.process(scene.frame(i * 33, (d) => { for (let k = 0; k < d.length; k++) d[k] = Math.min(255, d[k] + shift); }));
      if (s) got.push(s);
    }
    expect(got).toEqual([]);
  });

  it('synthetic precision / recall report', () => {
    const rnd = new JavaRandom(42);
    const labels: number[] = [], detections: number[] = [];
    let offset = 0;
    for (let clip = 0; clip < 60; clip++) {
      const positive = clip % 2 === 0;
      const speed = 3 + rnd.nextFloat() * 3;
      const dirRight = rnd.nextBoolean();
      const y0 = 20 + rnd.nextFloat() * 60;
      const dy = rnd.nextFloat() * 1.6 - 0.8;
      const stopAt = positive ? 60 : 6 + rnd.nextInt(10);
      const ball = !positive && clip % 3 === 0 ? null : (i: number): Pos => {
        if (i >= 5 && i <= 5 + stopAt) {
          const x = dirRight ? 96 + (i - 5) * speed : 96 - (i - 5) * speed;
          return x >= 0 && x <= w - 1 ? [x, y0 + (i - 5) * dy] : null;
        }
        return null;
      };
      const fielder = !positive && clip % 3 === 1 ? (i: number): Pos => [150 + i * 0.5, 50] : null;
      const s = run(1000 + clip, 70, ball, fielder);
      if (positive) labels.push(offset + 5 * 33 + Math.trunc(((dirRight ? w * 0.88 - 96 : 96 - w * 0.12) / speed) * 33));
      for (const x of s) detections.push(offset + x.timestampMs);
      offset += 100_000;
    }
    const r = Evaluation.score(labels, detections, 700);
    console.log(`SYNTHETIC boundary detection: TP=${r.truePositives} FP=${r.falsePositives} FN=${r.falseNegatives} precision=${r.precision.toFixed(2)} recall=${r.recall.toFixed(2)}`);
    expect(r.precision).toBeGreaterThanOrEqual(0.9);
    expect(r.recall).toBeGreaterThanOrEqual(0.8);
  }, 120_000);

  it('evaluation math', () => {
    const r = Evaluation.score([1000, 5000, 9000], [1200, 7000, 9100, 9200], 500);
    expect([r.truePositives, r.falsePositives, r.falseNegatives]).toEqual([2, 2, 1]);
  });

  it('clip buffer keeps recent frames', () => {
    const b = new ClipBuffer(10);
    for (let i = 0; i < 30; i++) b.add(new LumaFrame(2, 2, new Uint8Array(4), i * 100));
    expect(b.around(2900, 5000, 0).length).toBe(10);
    expect(b.around(2500, 500, 0).length).toBe(6);
  });

  it('zones preference string round trip', () => {
    const z = parseZones('0.88,0.05,1,0.95;0,0.05,0.12,0.95');
    expect(z).toEqual(zones);
    expect(formatZones(z)).toBe('0.88,0.05,1,0.95;0,0.05,0.12,0.95');
  });
});
