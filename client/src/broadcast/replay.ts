/*
 * Instant replay.
 *
 * ReplayBuffer keeps the last few seconds of the *camera picture* (no graphics) as small JPEGs, a few MB in total.
 * ReplayPlayer plays a slice of it back through the normal output canvas at normal or slow-motion speed, so the stream,
 * the recording and the preview all show the replay. Live audio and the scorebar keep running on top.
 *
 * The clock is injected so the logic is testable without a browser.
 */

export interface ReplayFrame { t: number; blob: Blob }

type Source = CanvasImageSource & { width?: number; height?: number };

/** Rolling buffer of camera frames, newest last. */
export class ReplayBuffer {
  private frames: ReplayFrame[] = [];
  private inflight = 0;
  private lastCaptureAt = -Infinity;
  private scratch: HTMLCanvasElement | OffscreenCanvas | null = null;

  constructor(readonly maxSeconds = 12, readonly captureFps = 20, readonly width = 960, readonly height = 540, private readonly quality = 0.68) {}

  get size(): number { return this.frames.length; }
  /** Seconds of video currently held. */
  get seconds(): number { return this.frames.length < 2 ? 0 : (this.frames[this.frames.length - 1].t - this.frames[0].t) / 1000; }
  get bytes(): number { let n = 0; for (const f of this.frames) n += f.blob.size; return n; }

  /** Adds an already encoded frame (also used by tests). Keeps the list ordered by time and trims old frames. */
  push(frame: ReplayFrame) {
    const f = this.frames;
    if (!f.length || frame.t >= f[f.length - 1].t) f.push(frame);
    else { let i = f.length - 1; while (i > 0 && f[i - 1].t > frame.t) i--; f.splice(i, 0, frame); }
    const cutoff = f[f.length - 1].t - this.maxSeconds * 1000;
    let drop = 0;
    while (drop < f.length - 1 && f[drop].t < cutoff) drop++;
    if (drop) f.splice(0, drop);
  }

  /** Frames of the last `seconds`, oldest first. */
  last(seconds: number): ReplayFrame[] {
    if (!this.frames.length) return [];
    const from = this.frames[this.frames.length - 1].t - seconds * 1000;
    return this.frames.filter((fr) => fr.t >= from);
  }

  clear() { this.frames = []; }

  /** Grabs the current picture of `source` if it is time (rate limited, and never more than two encodes in flight). */
  capture(source: Source, now: number) {
    if (now - this.lastCaptureAt < 1000 / this.captureFps - 4 || this.inflight >= 2) return;
    this.lastCaptureAt = now;
    if (!this.scratch) this.scratch = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(this.width, this.height) : Object.assign(document.createElement('canvas'), { width: this.width, height: this.height });
    const g = this.scratch.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!g) return;
    g.drawImage(source, 0, 0, this.width, this.height);
    this.inflight++;
    const done = (blob: Blob | null) => { this.inflight--; if (blob && blob.size > 0) this.push({ t: now, blob }); };
    try {
      const s = this.scratch;
      if ('convertToBlob' in s) s.convertToBlob({ type: 'image/jpeg', quality: this.quality }).then(done, () => done(null));
      else s.toBlob(done, 'image/jpeg', this.quality);
    } catch { this.inflight--; }
  }
}

/** Plays frames back at `speed` (1 = real time, 0.5 = half speed). Decodes a few frames ahead and drops bitmaps behind. */
export class ReplayPlayer {
  private bitmaps = new Map<number, ImageBitmap>();
  private pending = new Set<number>();
  private current: ImageBitmap | null = null;
  private startedAt: number;
  private done = false;
  readonly durationMs: number;

  constructor(private readonly frames: ReplayFrame[], readonly speed: number, now: number, private readonly decode: (b: Blob) => Promise<ImageBitmap> = (b) => createImageBitmap(b)) {
    this.startedAt = now;
    this.durationMs = frames.length < 2 ? 0 : (frames[frames.length - 1].t - frames[0].t) / speed;
  }

  get active(): boolean { return !this.done; }
  /** Real time (ms) the replay takes to play. */
  get lengthMs(): number { return this.durationMs; }

  /** Index of the source frame to show at wall-clock `now`. */
  indexAt(now: number): number {
    const f = this.frames;
    const src = f[0].t + (now - this.startedAt) * this.speed;
    let lo = 0, hi = f.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (f[mid].t <= src) lo = mid; else hi = mid - 1; }
    return lo;
  }

  /** Draws the replay picture over the whole of `g`. Returns false once the replay is finished. */
  draw(g: CanvasRenderingContext2D, W: number, H: number, now: number): boolean {
    if (this.done) return false;
    if (this.frames.length < 2 || now - this.startedAt >= this.durationMs) { this.finish(); return false; }
    const i = this.indexAt(now);
    for (let k = i; k < Math.min(this.frames.length, i + 6); k++) this.request(k);
    // Never close the picture still being shown while newer frames decode: drawing a closed bitmap throws.
    for (const [k, bm] of this.bitmaps) if (k < i - 1 && bm !== this.current) { bm.close(); this.bitmaps.delete(k); }
    // Newest decoded frame at or before the wanted one; hold the previous picture if decoding is still catching up.
    for (let k = i; k >= Math.max(0, i - 4); k--) { const bm = this.bitmaps.get(k); if (bm) { this.current = bm; break; } }
    if (this.current) g.drawImage(this.current, 0, 0, W, H);
    else { g.fillStyle = '#000'; g.fillRect(0, 0, W, H); }
    return true;
  }

  private request(k: number) {
    if (this.bitmaps.has(k) || this.pending.has(k)) return;
    this.pending.add(k);
    this.decode(this.frames[k].blob).then((bm) => {
      this.pending.delete(k);
      if (this.done) bm.close(); else this.bitmaps.set(k, bm);
    }, () => this.pending.delete(k));
  }

  finish() {
    this.done = true;
    for (const bm of this.bitmaps.values()) bm.close();
    this.bitmaps.clear();
    this.current = null;
  }

  /** Number of decoded bitmaps held (bounded by the look-ahead window). */
  get heldBitmaps(): number { return this.bitmaps.size; }
}
