/*
 * Port of core/ai/BoundaryDetector.kt — on-device, model-free event assistant.
 *
 * WHAT IT DOES: tracks small, fast-moving objects (a ball in flight) in a low-resolution greyscale copy
 * of the camera feed and raises a *suggestion* when such a track enters a boundary zone the user marked.
 *
 * WHAT IT DOES NOT DO: it never scores anything by itself, never decides runs, extras or dismissals,
 * and cannot reliably tell a four from a six from one fixed phone. Every suggestion must be confirmed
 * or rejected by the scorer. Accuracy on real footage has NOT been measured.
 */

/** 8-bit luma frame at analysis resolution (e.g. 192x108). */
export class LumaFrame {
  constructor(readonly width: number, readonly height: number, readonly data: Uint8Array | Uint8ClampedArray, readonly timestampMs: number) {
    if (data.length < width * height) throw new Error('Frame data too small');
  }
  at(x: number, y: number) { return this.data[y * this.width + x]; }
}

/** Axis-aligned zone in normalised coordinates (0..1), drawn over the boundary rope. */
export interface Zone { left: number; top: number; right: number; bottom: number }
export const zoneContains = (z: Zone, nx: number, ny: number) => nx >= z.left && nx <= z.right && ny >= z.top && ny <= z.bottom;

export type SuggestionType = 'POSSIBLE_BOUNDARY';

export interface Suggestion {
  type: SuggestionType;
  confidence: number;
  timestampMs: number;
  /** Weak hint only: the object rose steeply before reaching the zone (more six-like). */
  aerial: boolean;
  reason: string;
  track: [number, number][];
}

export interface DetectorConfig {
  zones: Zone[];
  minConfidence: number;
  diffThreshold: number;
  minBlobFraction: number;
  maxBlobFraction: number;
  /** Minimum speed in frame-widths per second to count as a struck ball. */
  minSpeed: number;
  cooldownMs: number;
}

export const detectorConfig = (c: Partial<DetectorConfig> & { zones: Zone[] }): DetectorConfig => ({
  zones: c.zones,
  minConfidence: c.minConfidence ?? 0.6,
  diffThreshold: c.diffThreshold ?? 28,
  minBlobFraction: c.minBlobFraction ?? 0.00005,
  maxBlobFraction: c.maxBlobFraction ?? 0.004,
  minSpeed: c.minSpeed ?? 0.25,
  cooldownMs: c.cooldownMs ?? 8000,
});

/** "l,t,r,b;l,t,r,b" (the Android preference format) ⇄ zones. */
export function parseZones(s: string): Zone[] {
  return s.split(';').map((p) => p.split(',').map(Number)).filter((a) => a.length === 4 && a.every(Number.isFinite))
    .map(([left, top, right, bottom]) => ({ left, top, right, bottom })).slice(0, 4);
}
export const formatZones = (zs: Zone[]) => zs.map((z) => [z.left, z.top, z.right, z.bottom].join(',')).join(';');

interface Blob { cx: number; cy: number; area: number }
class Track {
  points: [number, number, number][] = [];
  vx = 0; vy = 0; misses = 0; lastMs: number; reported = false;
  constructor(public x: number, public y: number, readonly startMs: number) { this.lastMs = startMs; }
}

export class BoundaryDetector {
  private previous: LumaFrame | null = null;
  private tracks: Track[] = [];
  private lastSuggestionMs = -Number.MAX_SAFE_INTEGER / 2;

  constructor(private config: DetectorConfig) {}
  updateConfig(c: DetectorConfig) { this.config = c; }
  reset() { this.previous = null; this.tracks = []; }

  /** Processes one frame; returns a suggestion when a confident boundary crossing is seen. */
  process(frame: LumaFrame): Suggestion | null {
    const prev = this.previous;
    this.previous = frame;
    if (!prev || prev.width !== frame.width || prev.height !== frame.height) return null;
    const dt = Math.max(1, frame.timestampMs - prev.timestampMs);
    if (dt > 500) { this.tracks = []; return null; }
    const blobs = this.findBlobs(prev, frame);
    this.associate(blobs, frame);
    const w = frame.width, h = frame.height;
    const cfg = this.config;
    let best: Suggestion | null = null;
    for (const t of this.tracks) {
      if (t.reported || t.points.length < 4) continue;
      const nx = t.x / w, ny = t.y / h;
      if (!cfg.zones.some((z) => zoneContains(z, nx, ny))) continue;
      const [sx, sy] = t.points[0];
      if (cfg.zones.some((z) => zoneContains(z, sx / w, sy / h))) continue;
      const conf = this.confidence(t, w);
      if (conf < cfg.minConfidence) continue;
      t.reported = true;
      if (frame.timestampMs - this.lastSuggestionMs < cfg.cooldownMs) continue;
      const ys = t.points.map((p) => p[1]);
      const aerial = (ys[0] - Math.min(...ys)) / h > 0.15;
      const s: Suggestion = {
        type: 'POSSIBLE_BOUNDARY', confidence: conf, timestampMs: frame.timestampMs, aerial,
        reason: `Fast object (${t.points.length} frames) crossed into a boundary zone`,
        track: t.points.map((p) => [p[0] / w, p[1] / h]),
      };
      if (!best || s.confidence > best.confidence) best = s;
    }
    if (best) this.lastSuggestionMs = frame.timestampMs;
    return best;
  }

  /** Frame differencing → binary mask → 4-connected components. */
  private findBlobs(a: LumaFrame, b: LumaFrame): Blob[] {
    const w = b.width, h = b.height, area = w * h;
    const mask = new Uint8Array(area);
    const thr = this.config.diffThreshold;
    for (let i = 0; i < area; i++) mask[i] = Math.abs(b.data[i] - a.data[i]) > thr ? 1 : 0;
    const minA = Math.max(1, Math.trunc(area * this.config.minBlobFraction));
    const maxA = Math.max(minA + 1, Math.trunc(area * this.config.maxBlobFraction));
    const blobs: Blob[] = [];
    const stack = new Int32Array(area);
    const seen = new Uint8Array(area);
    let totalChanged = 0;
    for (let i = 0; i < area; i++) {
      if (!mask[i] || seen[i]) continue;
      let sp = 0; stack[sp++] = i; seen[i] = 1;
      let n = 0, sx = 0, sy = 0;
      while (sp > 0) {
        const p = stack[--sp]; n++;
        const px = p % w, py = (p - px) / w;
        sx += px; sy += py;
        if (px > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack[sp++] = p - 1; }
        if (px < w - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack[sp++] = p + 1; }
        if (py > 0 && mask[p - w] && !seen[p - w]) { seen[p - w] = 1; stack[sp++] = p - w; }
        if (py < h - 1 && mask[p + w] && !seen[p + w]) { seen[p + w] = 1; stack[sp++] = p + w; }
      }
      totalChanged += n;
      if (n >= minA && n <= maxA) blobs.push({ cx: sx / n, cy: sy / n, area: n });
    }
    // Camera shake / exposure change: most of the frame changed → nothing is trustworthy.
    if (totalChanged > area * 0.25) { this.tracks = []; return []; }
    return blobs;
  }

  private associate(blobs: Blob[], frame: LumaFrame) {
    const now = frame.timestampMs;
    const gate = frame.width * 0.12;
    const used = new Array<boolean>(blobs.length).fill(false);
    for (const t of this.tracks) {
      const dtS = (now - t.lastMs) / 1000;
      const px = t.x + t.vx * dtS, py = t.y + t.vy * dtS;
      let bi = -1, bd = Number.MAX_VALUE;
      blobs.forEach((b, i) => {
        if (used[i]) return;
        const d = Math.hypot(b.cx - px, b.cy - py);
        if (d < gate && d < bd) { bd = d; bi = i; }
      });
      if (bi >= 0) {
        used[bi] = true;
        const b = blobs[bi];
        const dd = Math.max(0.001, dtS);
        const nvx = (b.cx - t.x) / dd, nvy = (b.cy - t.y) / dd;
        t.vx = t.points.length < 2 ? nvx : 0.5 * t.vx + 0.5 * nvx;
        t.vy = t.points.length < 2 ? nvy : 0.5 * t.vy + 0.5 * nvy;
        t.x = b.cx; t.y = b.cy; t.lastMs = now; t.misses = 0;
        t.points.push([b.cx, b.cy, now]);
      } else t.misses++;
    }
    this.tracks = this.tracks.filter((t) => !(t.misses > 2 || t.points.length > 90));
    blobs.forEach((b, i) => {
      if (!used[i] && this.tracks.length < 40) {
        const t = new Track(b.cx, b.cy, now);
        t.points.push([b.cx, b.cy, now]);
        this.tracks.push(t);
      }
    });
  }

  /** 0..1 from track length, speed, straightness and consistency. */
  private confidence(t: Track, w: number): number {
    const pts = t.points;
    const durS = Math.max(0.001, (pts[pts.length - 1][2] - pts[0][2]) / 1000);
    const steps: number[] = [];
    for (let i = 1; i < pts.length; i++) steps.push(Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const path = steps.reduce((a, b) => a + b, 0);
    const chord = Math.hypot(pts[pts.length - 1][0] - pts[0][0], pts[pts.length - 1][1] - pts[0][1]);
    const speed = chord / w / durS;
    if (speed < this.config.minSpeed) return 0;
    const straight = path > 0 ? chord / path : 0;
    const mean = Math.max(0.001, steps.reduce((a, b) => a + b, 0) / steps.length);
    const cv = Math.sqrt(steps.map((s) => (s - mean) * (s - mean)).reduce((a, b) => a + b, 0) / steps.length) / mean;
    const lengthScore = Math.min(1, pts.length / 8);
    const speedScore = Math.min(1, speed / (this.config.minSpeed * 3));
    const straightScore = Math.max(0, Math.min(1, (straight - 0.6) / 0.4));
    const consistency = Math.max(0, Math.min(1, 1 - cv));
    return Math.max(0, Math.min(1, 0.3 * lengthScore + 0.2 * speedScore + 0.3 * straightScore + 0.2 * consistency));
  }
}

/** Keeps the last few seconds of low-res frames so the scorer can review a suggestion. */
export class ClipBuffer {
  private frames: LumaFrame[] = [];
  constructor(private readonly maxFrames = 90) {}
  add(f: LumaFrame) { this.frames.push(f); while (this.frames.length > this.maxFrames) this.frames.shift(); }
  around(timestampMs: number, beforeMs = 2000, afterMs = 500): LumaFrame[] {
    return this.frames.filter((f) => f.timestampMs >= timestampMs - beforeMs && f.timestampMs <= timestampMs + afterMs);
  }
}

/** Precision / recall against hand-labelled event times (± tolerance). */
export const Evaluation = {
  score(labelsMs: number[], detectionsMs: number[], toleranceMs = 1500) {
    const unmatched = [...labelsMs];
    let tp = 0, fp = 0;
    for (const d of [...detectionsMs].sort((a, b) => a - b)) {
      let mi = -1;
      unmatched.forEach((m, i) => { if (mi < 0 || Math.abs(m - d) < Math.abs(unmatched[mi] - d)) mi = i; });
      if (mi >= 0 && Math.abs(unmatched[mi] - d) <= toleranceMs) { tp++; unmatched.splice(mi, 1); } else fp++;
    }
    const fn = unmatched.length;
    return {
      truePositives: tp, falsePositives: fp, falseNegatives: fn,
      precision: tp + fp === 0 ? 1 : tp / (tp + fp),
      recall: tp + fn === 0 ? 1 : tp / (tp + fn),
    };
  },
};

/** Converts RGBA pixels (from a downscaled canvas) to luma (BT.601 integer approximation). */
export function rgbaToLuma(rgba: Uint8ClampedArray, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  return out;
}
