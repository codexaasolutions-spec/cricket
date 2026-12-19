/*
 * Bowling action measurement (elbow extension) from slow-motion video.
 *
 * Law: the arm may be bent. Illegal is straightening it by more than 15 degrees between the moment the upper arm
 * reaches the horizontal and the moment the ball leaves the hand. So the result is a difference of two angles,
 * never the bend itself, and it always comes with its uncertainty.
 *
 * One camera only sees a flat projection of the arm. With a second video from the front the arm is rebuilt in 3D.
 */
export const LEGAL_LIMIT = 15;
/** Fewer pictures than this between horizontal and release (normal 30 fps video) cannot be measured. */
export const MIN_FRAMES = 8;

export interface Point { x: number; y: number }
/** One picture; y grows downwards as on screen. `checked`: a person confirmed or moved the points. */
export interface ArmFrame { t: number; shoulder: Point; elbow: Point; wrist: Point; checked: boolean }
export interface View { frames: readonly ArmFrame[]; horizontal: number; release: number }

export type Verdict = 'WITHIN' | 'UNCLEAR' | 'SUSPECT';
export interface Measurement {
  /** Degrees the elbow straightened. */
  extension: number;
  /** 95 % range: extension ± this. */
  uncertainty: number;
  verdict: Verdict;
  /** Elbow bend per sampled moment, start to release. */
  bend: number[];
  bendAtStart: number; bendAtRelease: number;
  frames: number;
  views: 1 | 2;
}

type V3 = [number, number, number];
const DEG = 180 / Math.PI;
const bendOf = (u: V3, f: V3) => {
  const dot = u[0] * f[0] + u[1] * f[1] + u[2] * f[2], n = Math.hypot(...u) * Math.hypot(...f);
  return n === 0 ? 0 : Math.acos(Math.max(-1, Math.min(1, dot / n))) * DEG;
};
/** 0 = straight arm. */
export const elbowBend = (a: ArmFrame) => bendOf([a.elbow.x - a.shoulder.x, a.elbow.y - a.shoulder.y, 0], [a.wrist.x - a.elbow.x, a.wrist.y - a.elbow.y, 0]);

/** First guess for the two moments; a person confirms them. Release is the highest wrist, close to the true moment. */
export function guessMoments(frames: readonly ArmFrame[]): { horizontal: number; release: number } {
  let release = 0;
  frames.forEach((f, i) => { if (f.shoulder.y - f.wrist.y > frames[release].shoulder.y - frames[release].wrist.y) release = i; });
  let horizontal = release;
  while (horizontal > 0 && frames[horizontal].elbow.y < frames[horizontal].shoulder.y) horizontal--;
  return { horizontal, release };
}

/** Straight-line weighted quadratic fit of y at x0. */
function localFit(xs: readonly number[], ys: readonly number[], w: readonly number[], x0: number): number {
  const m = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  xs.forEach((x, i) => { const p = [1, x - x0, (x - x0) ** 2]; for (let r = 0; r < 3; r++) { for (let c = 0; c < 3; c++) m[r][c] += w[i] * p[r] * p[c]; m[r][3] += w[i] * p[r] * ys[i]; } });
  for (let c = 0; c < 3; c++) {
    let best = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(m[r][c]) > Math.abs(m[best][c])) best = r;
    [m[c], m[best]] = [m[best], m[c]];
    if (Math.abs(m[c][c]) < 1e-12) return ys.reduce((a, b, i) => a + b * w[i], 0) / Math.max(1e-9, w.reduce((a, b) => a + b, 0));
    for (let r = 0; r < 3; r++) if (r !== c) { const k = m[r][c] / m[c][c]; for (let j = c; j < 4; j++) m[r][j] -= k * m[c][j]; }
  }
  return m[0][3] / m[0][0];
}

const median = (a: readonly number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : 0; };

/** A wide window: the elbow changes smoothly within a tenth of a second, and noise would look like straightening. */
const SPAN = 0.9;
/** Smooth curve through noisy values; single wrong points lose their influence. x runs 0..1 from horizontal to release. */
function smooth(xs: readonly number[], ys: readonly number[], at: readonly number[]): { curve: number[]; noise: number } {
  const span = Math.max(SPAN, 5 / xs.length);
  const weights = (x0: number, robust: readonly number[]) => xs.map((x, i) => { const d = Math.abs(x - x0) / span; return d >= 1 ? 0 : (1 - d ** 3) ** 3 * robust[i]; });
  let robust = xs.map(() => 1), noise = 0;
  for (let pass = 0; pass < 3; pass++) {
    const res = xs.map((x, i) => ys[i] - localFit(xs, ys, weights(x, robust), x));
    noise = 1.4826 * median(res.map(Math.abs));
    robust = res.map((r) => { const k = r / Math.max(1e-6, 4.7 * Math.max(noise, 0.3)); return Math.abs(k) >= 1 ? 1e-6 : (1 - k * k) ** 2; });
  }
  return { curve: at.map((x) => localFit(xs, ys, weights(x, robust), x)), noise };
}

/** Pictures used: the window plus a few around it, which steady the curve at both ends. */
function windowOf(v: View) {
  const n = v.release - v.horizontal, pad = Math.max(2, Math.round(n * 0.2));
  const from = Math.max(0, v.horizontal - pad), to = Math.min(v.frames.length - 1, v.release + Math.min(2, pad));
  const t0 = v.frames[v.horizontal].t, t1 = v.frames[v.release].t;
  const frames = v.frames.slice(from, to + 1);
  return { frames, xs: frames.map((f) => (f.t - t0) / (t1 - t0)), count: n + 1 };
}

/**
 * 95 % errors in degrees. VIEW comes from the simulation in tests/bowling-action.test.ts (arm turning towards the
 * camera, camera not square): with one camera a real 25 can look like 5, so one camera alone never clears a bowler.
 * JOINT is an estimate of how well the joints are placed and still has to be confirmed with real deliveries.
 */
const VIEW_ERROR = { 1: 15, 2: 6.5 } as const;
const JOINT_ERROR = { checked: 3, automatic: 7 } as const;

const STEPS = Array.from({ length: 25 }, (_, i) => i / 24);

export function measure(side: View, front: View | null = null): Measurement | null {
  const views = front ? [side, front] : [side];
  if (views.some((v) => v.release - v.horizontal + 1 < MIN_FRAMES)) return null;
  const parts = views.map(windowOf);
  let curve: number[], noise: number;
  if (!front) ({ curve, noise } = smooth(parts[0].xs, parts[0].frames.map(elbowBend), STEPS));
  else {
    // Arm segments per view as smooth curves; heights are seen by both cameras and give their common scale.
    const seg = parts.map((p) => {
      const c = (f: (a: ArmFrame) => number) => smooth(p.xs, p.frames.map(f), STEPS).curve;
      return { ux: c((a) => a.elbow.x - a.shoulder.x), uy: c((a) => a.shoulder.y - a.elbow.y), fx: c((a) => a.wrist.x - a.elbow.x), fy: c((a) => a.elbow.y - a.wrist.y) };
    });
    const [s, f] = seg;
    let sf = 0, ff = 0;
    STEPS.forEach((_, i) => { sf += s.uy[i] * f.uy[i] + s.fy[i] * f.fy[i]; ff += f.uy[i] ** 2 + f.fy[i] ** 2; });
    const k = ff > 0 ? sf / ff : 1;
    if (!(k > 0)) return null;
    curve = STEPS.map((_, i) => bendOf([s.ux[i], k * f.ux[i], (s.uy[i] + k * f.uy[i]) / 2], [s.fx[i], k * f.fx[i], (s.fy[i] + k * f.fy[i]) / 2]));
    noise = Math.max(...parts.map((p) => smooth(p.xs, p.frames.map(elbowBend), STEPS).noise));
  }
  let extension = 0, most = curve[0];
  for (const b of curve) { most = Math.max(most, b); extension = Math.max(extension, most - b); }
  const frames = Math.min(...parts.map((p) => p.count));
  const checked = parts.every((p) => p.frames.every((a) => a.checked));
  const random = 2 * noise * Math.sqrt(2) * Math.sqrt(3 / Math.max(3, frames * 0.6));
  const uncertainty = Math.hypot(random, VIEW_ERROR[front ? 2 : 1], checked ? JOINT_ERROR.checked : JOINT_ERROR.automatic);
  const verdict: Verdict = front && extension + uncertainty <= LEGAL_LIMIT ? 'WITHIN' : extension - uncertainty > LEGAL_LIMIT ? 'SUSPECT' : 'UNCLEAR';
  return { extension, uncertainty, verdict, bend: curve, bendAtStart: curve[0], bendAtRelease: curve[curve.length - 1], frames, views: front ? 2 : 1 };
}
