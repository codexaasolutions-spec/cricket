/*
 * Replay deck: the operator's player for the replay archive - play, slow motion, single frames, zoom, pan and drawing.
 * The same picture is shown to the operator and, after "take to air", to the viewers, so there is only one decoder.
 */
import { Observable } from '../data/settings';
import type { Gop, ReplayArchive, TimeRange } from './replayArchive';

export interface DeckState {
  label: string;
  from: number; to: number;
  playing: boolean;
  speed: number;
  loop: boolean;
  zoom: number;
  /** Centre of the visible part, 0..1 of the picture. */
  cx: number; cy: number;
  onAir: boolean;
}
export type Stroke = [number, number][];

export const MAX_ZOOM = 8;
/** Keeps the visible part inside the picture. */
export function clampView(zoom: number, cx: number, cy: number) {
  const z = Math.max(1, Math.min(MAX_ZOOM, zoom)), half = 0.5 / z;
  return { zoom: z, cx: Math.max(half, Math.min(1 - half, cx)), cy: Math.max(half, Math.min(1 - half, cy)) };
}

const FRAME_MS = 1000 / 30;
/** Decoded pictures kept ready. Phones have few hardware buffers, so this stays small. */
const AHEAD = 4;
const MAX_HELD = 6;

/** Decodes the picture belonging to a point in time; runs ahead while playing. */
class PictureSource {
  private decoder: VideoDecoder | null = null;
  private codec = '';
  private held: VideoFrame[] = [];
  /** Last picture before a jump, shown until the new one is decoded. */
  private stale: VideoFrame | null = null;
  private fed: { gop: Gop; t0: number; i: number } | null = null;
  private target = 0;
  private lastGoal = -Infinity;
  private ahead = false;
  private busy = false;
  private again = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(private readonly archive: ReplayArchive) {}

  /** Picture for the wanted time, or the closest earlier one while decoding. `exact` tells which. */
  picture(): { frame: VideoFrame | null; exact: boolean } {
    const limit = (this.target + FRAME_MS / 2) * 1000;
    let i = -1;
    while (i + 1 < this.held.length && this.held[i + 1].timestamp <= limit) i++;
    for (const f of this.held.splice(0, Math.max(0, i))) f.close();
    if (i < 0) return { frame: this.stale, exact: false };
    this.stale?.close(); this.stale = null;
    return { frame: this.held[0], exact: this.target * 1000 - this.held[0].timestamp < 1.6 * FRAME_MS * 1000 };
  }

  want(t: number, ahead: boolean) {
    this.target = t; this.ahead = ahead;
    void this.pump();
  }

  private reset() {
    if (this.held.length) { this.stale?.close(); this.stale = this.held.shift()!; for (const f of this.held) f.close(); this.held = []; }
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    this.fed = null;
    try { if (this.decoder && this.decoder.state !== 'closed') this.decoder.reset(); } catch { this.decoder = null; }
    this.codec = '';
  }

  private configure(gop: Gop) {
    if (this.codec === gop.codec && this.decoder?.state === 'configured') return;
    if (!this.decoder || this.decoder.state === 'closed') {
      this.decoder = new VideoDecoder({
        output: (f) => { if (this.closed) { f.close(); return; } this.held.push(f); this.picture(); void this.pump(); },
        error: () => { this.decoder = null; this.codec = ''; this.fed = null; },
      });
    }
    this.decoder.configure({ codec: gop.codec, codedWidth: gop.width, codedHeight: gop.height, optimizeForLatency: true });
    this.codec = gop.codec;
  }

  private async pump(): Promise<void> {
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    try { do { this.again = false; await this.step(); } while (this.again && !this.closed); } catch { this.reset(); } finally { this.busy = false; }
  }

  private async step() {
    if (!this.ahead && this.picture().exact) return;
    const goal = this.target + FRAME_MS / 2;
    const want = this.archive.indexAt(goal);
    const ref = want < 0 ? null : this.archive.ref(want);
    if (!ref || this.closed) return;
    const fedIndex = this.fed ? this.archive.indexAt(this.fed.t0) : -1;
    const backwards = goal < this.lastGoal && !(this.held[0]?.timestamp <= goal * 1000);
    this.lastGoal = goal;
    // Backwards, or a jump over more than the next group: start again at the group's first picture.
    if (!this.fed || backwards || want > fedIndex + 1) {
      const gop = await this.archive.read(ref.t0);
      if (!gop || this.closed) return;
      this.reset(); this.configure(gop);
      this.fed = { gop, t0: ref.t0, i: -1 };
    }
    for (;;) {
      const fed = this.fed as PictureSource['fed'];
      if (!fed || !this.decoder) return;
      let next = fed.gop.frames[fed.i + 1];
      if (!next) {
        // The group may still have been growing when it was read.
        const at = this.archive.indexAt(fed.t0), now = this.archive.ref(at);
        if (now && now.t0 === fed.t0 && now.t1 > (fed.gop.frames.at(-1)?.t ?? 0)) { const g = await this.archive.read(fed.t0); if (g && this.fed === fed) fed.gop = g; next = fed.gop.frames[fed.i + 1]; }
        if (!next) {
          const ref2 = this.archive.ref(at + 1);
          if (!ref2 || (ref2.t0 > goal && !this.ahead)) break;
          const g = await this.archive.read(ref2.t0);
          if (!g || this.fed !== fed || this.closed) return;
          this.configure(g);
          this.fed = { gop: g, t0: ref2.t0, i: -1 };
          continue;
        }
      }
      const needed = next.t <= this.target + FRAME_MS / 2;
      if (!needed && (!this.ahead || next.t > this.target + AHEAD * FRAME_MS + 500 || this.held.length + this.decoder.decodeQueueSize >= MAX_HELD)) break;
      if (needed && this.decoder.decodeQueueSize > 40) break;
      this.decoder.decode(new EncodedVideoChunk({ type: fed.i < 0 ? 'key' : 'delta', timestamp: Math.round(next.t * 1000), data: fed.gop.data.subarray(next.offset, next.offset + next.size) }));
      fed.i++;
    }
    // Some phone decoders keep the last pictures until more arrive; when nothing more comes, push them out.
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      if (this.closed || this.ahead || this.picture().exact || this.decoder?.state !== 'configured') return;
      const d = this.decoder;
      d.flush().then(() => { if (this.decoder === d) this.fed = null; }, () => undefined);
    }, 120);
  }

  close() { this.reset(); this.closed = true; this.stale?.close(); this.stale = null; try { this.decoder?.close(); } catch { /* closed */ } this.decoder = null; }
}

export class ReplayDeck {
  readonly state = new Observable<DeckState>({ label: '', from: 0, to: 0, playing: false, speed: 1, loop: false, zoom: 1, cx: 0.5, cy: 0.5, onAir: false });
  /** Position in archive time (ms); changes every frame, so it is not part of the observable state. */
  pos = 0;
  strokes: Stroke[] = [];
  private last: number | null = null;
  private seekAt = -Infinity;
  private waiting = false;
  private returnToLive = false;
  private steps: Promise<void> = Promise.resolve();
  private source: PictureSource;

  constructor(private readonly archive: ReplayArchive, private readonly onAirChange: (on: boolean, slow: boolean) => void) { this.source = new PictureSource(archive); }

  private set(p: Partial<DeckState>) {
    const before = this.state.value, next = { ...before, ...p };
    this.state.set(next);
    if (next.onAir !== before.onAir || (next.onAir && next.speed !== before.speed)) this.onAirChange(next.onAir, next.speed < 1);
  }

  get loaded(): boolean { return this.state.value.to > 0; }

  /** Opens a part of the match. Zoom and drawings start fresh. */
  open(range: TimeRange, label: string, play = true): boolean {
    const all = this.archive.range;
    if (!all) return false;
    const from = Math.max(all.from, range.from), to = Math.min(all.to, range.to);
    if (to - from < 200) return false;
    this.strokes = []; this.returnToLive = false;
    this.set({ label, from, to, zoom: 1, cx: 0.5, cy: 0.5 });
    this.seek(from);
    this.set({ playing: play });
    return true;
  }

  /** One tap: plays on air once and returns to the live picture. */
  playOnAir(range: TimeRange, label: string, speed: number): boolean {
    if (!this.open(range, label)) return false;
    this.set({ speed, loop: false, onAir: true });
    this.returnToLive = true;
    return true;
  }

  play() {
    const s = this.state.value;
    if (this.pos >= s.to - FRAME_MS) this.seek(s.from);
    this.last = null; this.set({ playing: true });
  }
  pause() { this.returnToLive = false; this.set({ playing: false }); this.source.want(this.pos, false); }
  setSpeed(speed: number) { this.set({ speed }); }
  setLoop(loop: boolean) { this.set({ loop }); }
  setView(zoom: number, cx: number, cy: number) { this.set(clampView(zoom, cx, cy)); }
  setOnAir(onAir: boolean) { this.returnToLive = false; this.set({ onAir }); }

  seek(t: number) {
    const s = this.state.value;
    this.pos = Math.max(s.from, Math.min(s.to, t));
    this.waiting = true; this.seekAt = performance.now(); this.last = null;
    this.source.want(this.pos, s.playing);
  }

  /** Moves the start or the end of the opened part, e.g. to see the run-up too. */
  setRange(from: number, to: number) {
    const all = this.archive.range;
    if (!all) return;
    const f = Math.max(all.from, from), e = Math.min(all.to, to);
    if (e - f < 200) return;
    this.set({ from: f, to: e });
    if (this.pos < f || this.pos > e) this.seek(this.pos);
  }

  /** One picture forwards or backwards. */
  step(dir: 1 | -1): Promise<void> {
    this.pause();
    return (this.steps = this.steps.then(async () => {
      const i = this.archive.indexAt(this.pos + FRAME_MS / 2), ref = this.archive.ref(i);
      const gop = ref && await this.archive.read(ref.t0);
      if (!gop) return;
      let k = -1;
      while (k + 1 < gop.frames.length && gop.frames[k + 1].t <= this.pos + FRAME_MS / 2) k++;
      const t = gop.frames[k + dir]?.t ?? (dir > 0 ? this.archive.ref(i + 1)?.t0 : this.archive.ref(i - 1)?.t1);
      if (t == null) return;
      const s = this.state.value;
      if (t < s.from || t > s.to) this.setRange(Math.min(s.from, t), Math.max(s.to, t));
      this.seek(t);
    }).catch(() => undefined));
  }

  /** Moves the position on; called by whoever draws first. */
  private advance(now: number) {
    const s = this.state.value;
    if (this.waiting && (this.source.picture().exact || now - this.seekAt > 2000)) { this.waiting = false; this.last = now; }
    if (!s.playing || this.waiting) { this.last = now; return; }
    const dt = Math.max(0, Math.min(250, now - (this.last ?? now)));
    this.last = Math.max(now, this.last ?? now);
    this.pos += dt * s.speed;
    // Nothing was recorded here (camera was off): jump to the next picture.
    const i = this.archive.indexAt(this.pos), ref = this.archive.ref(i), next = this.archive.ref(i + 1);
    if (ref && next && this.pos > ref.t1 + 300 && next.t0 - ref.t1 > 600) this.pos = next.t0;
    if (this.pos >= s.to) {
      if (s.loop) { this.seek(s.from); return; }
      this.pos = s.to;
      if (this.returnToLive) { this.returnToLive = false; this.set({ playing: false, onAir: false }); } else this.set({ playing: false });
    }
    this.source.want(this.pos, this.state.value.playing);
  }

  /** Draws the current picture; false while there is nothing to show yet. */
  draw(g: CanvasRenderingContext2D, W: number, H: number, now: number): boolean {
    if (!this.loaded) return false;
    this.advance(now);
    const { frame } = this.source.picture();
    if (!frame) return false;
    const { zoom, cx, cy } = this.state.value;
    const w = frame.displayWidth / zoom, h = frame.displayHeight / zoom;
    const x = cx * frame.displayWidth - w / 2, y = cy * frame.displayHeight - h / 2;
    g.save();
    g.imageSmoothingQuality = 'high';
    g.drawImage(frame, x, y, w, h, 0, 0, W, H);
    g.lineCap = g.lineJoin = 'round';
    for (const [color, width] of [['#000', 9], ['#ffe14d', 5]] as const) {
      g.strokeStyle = color; g.lineWidth = (width * Math.max(W, H)) / 1280;
      for (const s of this.strokes) {
        g.beginPath();
        s.forEach(([px, py], i) => { const X = ((px - cx) * zoom + 0.5) * W, Y = ((py - cy) * zoom + 0.5) * H; if (i) g.lineTo(X, Y); else g.moveTo(X, Y); });
        g.stroke();
      }
    }
    g.restore();
    return true;
  }

  close() { if (this.state.value.onAir) this.set({ onAir: false, playing: false }); this.source.close(); }
}
