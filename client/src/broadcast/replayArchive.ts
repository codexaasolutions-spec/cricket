/*
 * Replay archive: the clean camera picture (no graphics) of the whole match, kept on this device so any ball or any
 * moment can be reviewed later. Pictures are compressed with WebCodecs in one-second groups that decode on their own,
 * which makes every single frame reachable. Groups are stored in a separate IndexedDB database, away from scoring data.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { FrameTimes } from './outputTrack';

/** [matchId, first frame ms, last frame ms, bytes] - the keys alone are the index of the whole match. */
type GopKey = [string, number, number, number];
export interface GopRef { t0: number; t1: number; bytes: number }
export interface GopFrame { t: number; offset: number; size: number }
export interface Gop { codec: string; width: number; height: number; frames: GopFrame[]; data: Uint8Array }
export interface TimeRange { from: number; to: number }

interface ReplayDB extends DBSchema {
  gops: { key: GopKey; value: Gop };
  marks: { key: [string, string]; value: number };
}

const GOP_MS = 1000;
const MEMORY_GOPS = 20;
/** Replay video of other matches is removed after a week. */
const KEEP_OTHER_MS = 7 * 86_400_000;
/** The newest pictures are never removed, so "replay the last ball" always works. */
const KEEP_RECENT_MS = 120_000;
const FREE_TARGET = 800 * 1024 * 1024;
const FREE_STEP = 200 * 1024 * 1024;

let db: Promise<IDBPDatabase<ReplayDB>> | null = null;
const openReplayDb = () => (db ??= openDB<ReplayDB>('pocket_cricket_replay', 1, { upgrade(d) { d.createObjectStore('gops'); d.createObjectStore('marks'); } }));
const ofMatch = (id: string) => IDBKeyRange.bound([id], [id, []]);

/** Removes the stored replay video of a match. */
export async function deleteReplays(matchId: string): Promise<void> {
  const d = await openReplayDb();
  await Promise.all([d.delete('gops', ofMatch(matchId)), d.delete('marks', ofMatch(matchId))]);
}

/** Wall-clock time that never jumps while the page is open. */
export const archiveTime = (now = performance.now()) => performance.timeOrigin + now;

/** Part of the recording that shows a ball: the scorer taps after the ball is over, so most of it lies before the mark. */
export function ballWindow(mark: number, previousMark: number | null): TimeRange {
  let from = mark - 12_000;
  if (previousMark != null && previousMark > from && mark - previousMark > 5000) from = previousMark;
  return { from, to: mark + 1500 };
}

/** What to delete when storage runs low: oldest pictures between balls first, then the oldest balls. */
export function planPrune(gops: readonly GopRef[], keep: readonly TimeRange[], bytes: number, now: number): GopRef[] {
  const old = gops.filter((g) => g.t1 < now - KEEP_RECENT_MS);
  const ball = (g: GopRef) => keep.some((r) => g.t1 >= r.from && g.t0 <= r.to);
  const out: GopRef[] = [];
  let freed = 0;
  for (const g of [...old.filter((x) => !ball(x)), ...old.filter(ball)]) {
    if (freed >= bytes) break;
    out.push(g); freed += g.bytes;
  }
  return out;
}

const level = (w: number, h: number) => (w * h > 1280 * 720 ? '28' : '1F');

export class ReplayArchive {
  /** Every stored group, oldest first; the group being filled is added when it is complete. */
  readonly gops: GopRef[] = [];
  readonly marks = new Map<string, number>();
  private memory = new Map<number, Gop>();
  private encoder: VideoEncoder | null = null;
  private candidate = 0;
  private starting = false;
  private failed = typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined';
  private open: { frames: GopFrame[]; parts: Uint8Array[]; bytes: number } | null = null;
  private codec = '';
  private lastKeyAt = -Infinity;
  private skip = false;
  private times = new FrameTimes();
  private saved = 0;
  private persist = true;
  private closed = false;

  constructor(readonly matchId: string, private readonly width: number, private readonly height: number) {}

  /** False where the browser cannot record the archive; the short picture buffer is used there instead. */
  get supported(): boolean { return !this.failed; }
  get bytes(): number { return this.gops.reduce((n, g) => n + g.bytes, 0); }
  get range(): TimeRange | null {
    const first = this.gops[0]?.t0 ?? this.open?.frames[0]?.t, last = this.open?.frames.at(-1)?.t ?? this.gops.at(-1)?.t1;
    return first == null || last == null ? null : { from: first, to: last };
  }

  async load(): Promise<void> {
    if (this.failed) return;
    try {
      const d = await openReplayDb();
      const all = await d.getAllKeys('gops');
      for (const k of all) if (k[0] !== this.matchId && k[2] < archiveTime() - KEEP_OTHER_MS) void d.delete('gops', k).catch(() => undefined);
      const mine = all.filter((k) => k[0] === this.matchId).map(([, t0, t1, bytes]) => ({ t0, t1, bytes }));
      this.gops.unshift(...mine.filter((g) => !this.gops.some((x) => x.t0 === g.t0)));
      const keys = await d.getAllKeys('marks', ofMatch(this.matchId)), values = await d.getAll('marks', ofMatch(this.matchId));
      keys.forEach((k, i) => { if (!this.marks.has(k[1])) this.marks.set(k[1], values[i]); });
    } catch { this.persist = false; }
  }

  /** Remembers when a ball was scored. */
  mark(eventId: string, at = archiveTime()) {
    if (this.marks.has(eventId)) return;
    this.marks.set(eventId, at);
    if (this.persist) void openReplayDb().then((d) => d.put('marks', at, [this.matchId, eventId])).catch(() => undefined);
  }

  /** True when there is video for at least part of the range. */
  has(r: TimeRange): boolean { const all = this.range; return all != null && r.from < all.to && this.indexAt(r.to) >= 0 && (this.ref(this.indexAt(r.to))?.t1 ?? 0) > r.from; }

  /** Adds the picture. `half` halves the rate on a struggling phone. */
  capture(source: HTMLCanvasElement | OffscreenCanvas, now: number, cameraTimestamp: number | null, half: boolean) {
    if (this.failed || this.closed) return;
    if (!this.encoder) { void this.start(); return; }
    this.skip = half && !this.skip;
    if (this.skip || this.encoder.state !== 'configured' || this.encoder.encodeQueueSize > 4) return;
    const t = archiveTime(this.times.next(now, cameraTimestamp) / 1000);
    const keyFrame = t - this.lastKeyAt >= GOP_MS;
    if (keyFrame) this.lastKeyAt = t;
    const frame = new VideoFrame(source, { timestamp: Math.round(t * 1000), alpha: 'discard' });
    try { this.encoder.encode(frame, { keyFrame }); } catch { /* the error callback picks another encoder */ } finally { frame.close(); }
  }

  private async start() {
    if (this.starting) return;
    this.starting = true;
    const base = { width: this.width, height: this.height, framerate: 30, bitrate: Math.min(6_000_000, Math.round(this.width * this.height * 3.6)), latencyMode: 'realtime' as const };
    const avc = { codec: `avc1.42E0${level(this.width, this.height)}`, avc: { format: 'annexb' as const } };
    const candidates: VideoEncoderConfig[] = [
      { ...base, ...avc, hardwareAcceleration: 'prefer-hardware' }, { ...base, ...avc },
      { ...base, codec: 'vp8', hardwareAcceleration: 'prefer-hardware' }, { ...base, codec: 'vp8' },
    ];
    for (; this.candidate < candidates.length && !this.closed; this.candidate++) {
      const config = candidates[this.candidate];
      try {
        if (!(await VideoEncoder.isConfigSupported(config)).supported) continue;
        const encoder = new VideoEncoder({ output: (c) => this.onChunk(c), error: () => { this.encoder = null; this.starting = false; this.candidate++; this.finishGop(); } });
        encoder.configure(config);
        this.codec = config.codec; this.lastKeyAt = -Infinity;
        if (this.closed) encoder.close(); else this.encoder = encoder;
        return;
      } catch { /* next */ }
    }
    if (!this.closed) this.failed = true;
  }

  private onChunk(c: EncodedVideoChunk) {
    if (c.type === 'key') this.finishGop();
    else if (!this.open) return;
    const g = (this.open ??= { frames: [], parts: [], bytes: 0 });
    const part = new Uint8Array(c.byteLength);
    c.copyTo(part);
    g.frames.push({ t: c.timestamp / 1000, offset: g.bytes, size: part.length });
    g.parts.push(part); g.bytes += part.length;
  }

  private pack(g: NonNullable<ReplayArchive['open']>): Gop {
    const data = new Uint8Array(g.bytes);
    g.parts.forEach((p, i) => data.set(p, g.frames[i].offset));
    return { codec: this.codec, width: this.width, height: this.height, frames: [...g.frames], data };
  }

  private finishGop() {
    const g = this.open;
    this.open = null;
    if (!g) return;
    const ref: GopRef = { t0: g.frames[0].t, t1: g.frames[g.frames.length - 1].t, bytes: g.bytes };
    const gop = this.pack(g);
    this.gops.push(ref);
    this.remember(ref.t0, gop);
    if (this.persist) void this.save(ref, gop);
  }

  private remember(t0: number, gop: Gop) {
    this.memory.delete(t0); this.memory.set(t0, gop);
    if (this.memory.size > MEMORY_GOPS) this.memory.delete(this.memory.keys().next().value!);
  }

  private async save(ref: GopRef, gop: Gop) {
    try {
      const d = await openReplayDb();
      await d.put('gops', gop, [this.matchId, ref.t0, ref.t1, ref.bytes]);
      if (this.saved++ % 30 === 0) await this.makeRoom(d);
    } catch {
      // Storage full: delete some and go on. The scoring database is never touched.
      await openReplayDb().then((d) => this.prune(d, FREE_STEP)).catch(() => undefined);
    }
  }

  private async makeRoom(d: IDBPDatabase<ReplayDB>) {
    const e = await navigator.storage?.estimate?.();
    if (e?.quota == null) return;
    const free = e.quota - (e.usage ?? 0);
    if (free < Math.min(FREE_TARGET, e.quota * 0.3)) await this.prune(d, FREE_STEP);
  }

  private async prune(d: IDBPDatabase<ReplayDB>, bytes: number) {
    const others = (await d.getAllKeys('gops')).filter((k) => k[0] !== this.matchId).sort((a, b) => a[1] - b[1]);
    let freed = 0;
    for (const k of others) { if (freed >= bytes) return; await d.delete('gops', k); freed += k[3]; }
    const marks = [...this.marks.values()].sort((a, b) => a - b);
    for (const g of planPrune(this.gops, marks.map((m, i) => ballWindow(m, marks[i - 1] ?? null)), bytes - freed, archiveTime())) {
      await d.delete('gops', [this.matchId, g.t0, g.t1, g.bytes]);
      const i = this.gops.indexOf(g);
      if (i >= 0) this.gops.splice(i, 1);
      this.memory.delete(g.t0);
    }
  }

  /** Deletes all stored video of this match; recording goes on. */
  async clear() {
    this.gops.length = 0; this.memory.clear();
    await openReplayDb().then((d) => d.delete('gops', ofMatch(this.matchId))).catch(() => undefined);
  }

  /** Number of groups, including the one being filled. */
  get count(): number { return this.gops.length + (this.open ? 1 : 0); }
  ref(i: number): GopRef | null {
    if (i < this.gops.length) return this.gops[i] ?? null;
    const f = i === this.gops.length ? this.open?.frames : null;
    return f ? { t0: f[0].t, t1: f[f.length - 1].t, bytes: 0 } : null;
  }
  /** Last group that starts at or before t; -1 when t lies before the first picture. */
  indexAt(t: number): number {
    let lo = -1, hi = this.count - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (this.ref(mid)!.t0 <= t) lo = mid; else hi = mid - 1; }
    return lo;
  }
  /** Pictures of a group by its start time (positions shift when old groups are deleted). */
  async read(t0: number): Promise<Gop | null> {
    if (this.open && this.open.frames[0].t === t0) return this.pack(this.open);
    const cached = this.memory.get(t0);
    if (cached) return cached;
    const g = this.gops[this.indexAt(t0)];
    if (g?.t0 !== t0) return null;
    try {
      const gop = await (await openReplayDb()).get('gops', [this.matchId, g.t0, g.t1, g.bytes]);
      if (gop) this.remember(t0, gop);
      return gop ?? null;
    } catch { return null; }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const e = this.encoder;
    this.encoder = null;
    try { await e?.flush(); e?.close(); } catch { /* already closed */ }
    this.finishGop();
  }
}
