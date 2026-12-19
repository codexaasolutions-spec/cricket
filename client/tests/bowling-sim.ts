/* A bowling arm in 3D with a known elbow extension, filmed by ordinary phones: shows how wrong the measurement can be. */
import type { ArmFrame, View } from '../src/core/bowling/action';

type V = [number, number, number];
const add = (a: V, b: V, k = 1): V => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V): V => { const n = Math.hypot(...a); return [a[0] / n, a[1] / n, a[2] / n]; };
const rot = (v: V, axis: V, r: number): V => { const c = Math.cos(r), s = Math.sin(r), k = axis[0] * v[0] + axis[1] * v[1] + axis[2] * v[2]; return add(add([v[0] * c, v[1] * c, v[2] * c], cross(axis, v), s), axis, k * (1 - c)); };
const RAD = Math.PI / 180;

export function rng(seed: number) { let s = seed >>> 0; const u = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) + 0.5) / 2 ** 32; return { u, n: () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u()) }; }

export interface Sim { bend0: number; extension: number; fps: number; seed: number; noisePx: number }

/** x = towards the batter, y = sideways, z = up. The arm goes from horizontal (behind) over the top. */
export function simulate({ bend0, extension, fps, seed, noisePx }: Sim): { side: View; front: View } {
  const r = rng(seed);
  for (let i = 0; i < 5; i++) r.u();
  const tilt = (5 + 20 * r.u()) * RAD, roll0 = 360 * r.u() * RAD, roll = (r.u() - 0.5) * 90 * RAD, duration = 0.1 + 0.04 * r.u();
  const misS = r.n() * 7 * RAD, misF = r.n() * 7 * RAD;
  const at = (x: number) => {
    const el = (x * 95) * RAD;
    const plane = (v: V) => rot(v, [1, 0, 0], tilt);
    const u = plane([-Math.cos(el), 0, Math.sin(el)]);
    const axis = rot(norm(plane([0, 1, 0])), u, roll0 + roll * x);
    const k = Math.max(0, Math.min(1, x)), bend = bend0 - extension * k * k * (3 - 2 * k);
    const shoulder: V = [x * 0.5, 0, 1.5 + 0.1 * x], elbow = add(shoulder, u, 0.31);
    return { shoulder, elbow, wrist: add(elbow, rot(u, axis, bend * RAD), 0.27) };
  };
  const film = (yaw: number, dist: number, flip: 1 | -1): View => {
    // Camera looks along `d`; a person fills about half of a 1080p picture.
    const d: V = [Math.sin(yaw), Math.cos(yaw), 0], right: V = [d[1] * flip, -d[0] * flip, 0], focal = 540 * dist / 1.9;
    const project = (p: V) => { const q = add(p, [0.25, 0, 1.2], -1), depth = dist + q[0] * d[0] + q[1] * d[1]; return { x: 960 + (focal * (q[0] * right[0] + q[1] * right[1])) / depth + r.n() * noisePx, y: 540 - (focal * q[2]) / depth + r.n() * noisePx }; };
    const n = Math.round(duration * fps), pad = Math.ceil(n * 0.25), frames: ArmFrame[] = [];
    for (let i = -pad; i <= n + pad; i++) { const a = at(i / n); frames.push({ t: i / fps, shoulder: project(a.shoulder), elbow: project(a.elbow), wrist: project(a.wrist), checked: true }); }
    return { frames, horizontal: pad, release: pad + n };
  };
  return { side: film(misS, 8, 1), front: film(Math.PI / 2 + misF, 14, 1) };
}
