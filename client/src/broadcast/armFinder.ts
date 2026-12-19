/*
 * Finds the bowler's shoulder, elbow and wrist in every picture of a (slow-motion) video. Runs completely on this
 * device with the MediaPipe pose model; the video is never uploaded.
 */
import type { NormalizedLandmark, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { ArmFrame, Point } from '../core/bowling/action';

/** Long enough for a 240 fps delivery; more would fill a phone's memory. */
export const MAX_PICTURES = 160;
const LONG_SIDE = 1280;

export interface Picture { t: number; image: Blob; people: NormalizedLandmark[][] }
export interface Capture { width: number; height: number; pictures: Picture[]; truncated: boolean }
export type Arm = 'LEFT' | 'RIGHT';

let model: Promise<PoseLandmarker> | null = null;
function loadModel(): Promise<PoseLandmarker> {
  model ??= (async () => {
    const { FilesetResolver, PoseLandmarker } = await import('@mediapipe/tasks-vision');
    return PoseLandmarker.createFromOptions(await FilesetResolver.forVisionTasks('/pose'), {
      baseOptions: { modelAssetPath: '/pose/pose_landmarker_full.task', delegate: 'CPU' }, runningMode: 'IMAGE', numPoses: 4, minPoseDetectionConfidence: 0.3,
    });
  })();
  model.catch(() => { model = null; });
  return model;
}

/** Shows the picture at `t` and returns its own exact time. */
export function seekTo(v: HTMLVideoElement, t: number): Promise<number> {
  return new Promise((resolve) => {
    let shown: number | null = null, done = false;
    const finish = () => { if (!done) { done = true; v.removeEventListener('seeked', onSeeked); resolve(shown ?? v.currentTime); } };
    const id = v.requestVideoFrameCallback?.((_n, m) => { shown = m.mediaTime; if (!v.seeking) finish(); });
    const onSeeked = () => { if (shown != null || id == null) finish(); else setTimeout(() => { if (!done && id != null) v.cancelVideoFrameCallback(id); finish(); }, 120); };
    v.addEventListener('seeked', onSeeked);
    setTimeout(finish, 3000);
    v.currentTime = t;
  });
}

/** Reads every picture between `from` and `to` (seconds) and looks for people in it. */
export async function capture(v: HTMLVideoElement, from: number, to: number, onProgress: (p: number) => void, cancelled: () => boolean): Promise<Capture> {
  const landmarker = await loadModel();
  v.pause();
  const scale = Math.min(1, LONG_SIDE / Math.max(v.videoWidth, v.videoHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  const pictures: Picture[] = [];
  let last = -1, gap = 0, at = from;
  while (at <= to + 1e-4 && pictures.length < MAX_PICTURES && !cancelled()) {
    const t = await seekTo(v, at);
    if (t > last + 1e-4) {
      if (last >= 0) gap = gap ? Math.min(gap, t - last) : t - last;
      last = t;
      if (t > to + 1e-3) break;
      g.drawImage(v, 0, 0, c.width, c.height);
      const people = landmarker.detect(c).landmarks;
      const image = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.92));
      if (image) pictures.push({ t, image, people });
      // Aim for the middle of the next picture; its length is only known after two pictures.
      at = t + (gap ? gap * 1.5 : 1 / 480);
    } else at += gap ? gap / 2 : 1 / 480;
    onProgress(Math.min(1, (at - from) / Math.max(0.001, to - from)));
    await new Promise((r) => setTimeout(r));
  }
  return { width: c.width, height: c.height, pictures, truncated: pictures.length >= MAX_PICTURES };
}

const JOINTS = { LEFT: [11, 13, 15], RIGHT: [12, 14, 16] } as const;
const chest = (p: NormalizedLandmark[]): Point => ({ x: (p[11].x + p[12].x) / 2, y: (p[11].y + p[12].y) / 2 });

/** The bowler is the person whose hand rises highest over the shoulder, measured in body size. */
export function findBowler(c: Capture): { picture: number; at: Point; arm: Arm } | null {
  let best: { picture: number; at: Point; arm: Arm } | null = null, top = 0;
  c.pictures.forEach((pic, picture) => pic.people.forEach((p) => {
    const body = Math.abs((p[23].y + p[24].y) / 2 - chest(p).y) || 1;
    for (const arm of ['LEFT', 'RIGHT'] as const) {
      const [s, , w] = JOINTS[arm], reach = ((p[s].y - p[w].y) / Math.max(0.03, body)) * body ** 0.5;
      if (reach > top) { top = reach; best = { picture, at: chest(p), arm }; }
    }
  }));
  return best;
}

/** Follows one person from a picture in both directions and returns the arm; missing pictures are filled in between. */
export function followArm(c: Capture, start: { picture: number; at: Point; arm: Arm }): ArmFrame[] {
  const found: (NormalizedLandmark[] | null)[] = c.pictures.map(() => null);
  for (const dir of [1, -1] as const) {
    let at = start.at;
    for (let i = start.picture; i >= 0 && i < c.pictures.length; i += dir) {
      const near = c.pictures[i].people.map((p) => ({ p, d: Math.hypot((chest(p).x - at.x) * c.width, (chest(p).y - at.y) * c.height) })).sort((a, b) => a.d - b.d)[0];
      if (near && near.d < Math.max(c.width, c.height) * 0.08) { found[i] = near.p; at = chest(near.p); }
    }
  }
  const [s, e, w] = JOINTS[start.arm];
  const point = (i: number, joint: number): Point => {
    let a = i, b = i;
    while (a >= 0 && !found[a]) a--;
    while (b < found.length && !found[b]) b++;
    const pa = found[a]?.[joint] ?? found[b]?.[joint], pb = found[b]?.[joint] ?? pa;
    if (!pa || !pb) return { x: start.at.x * c.width, y: start.at.y * c.height };
    const k = a >= 0 && b < found.length && b > a ? (i - a) / (b - a) : 0;
    return { x: (pa.x + (pb.x - pa.x) * k) * c.width, y: (pa.y + (pb.y - pa.y) * k) * c.height };
  };
  return c.pictures.map((pic, i) => ({ t: pic.t, shoulder: point(i, s), elbow: point(i, e), wrist: point(i, w), checked: false }));
}
