/*
 * Local recording in 5-minute segments (port of SegmentedRecorder). Each segment is a complete,
 * playable file saved to IndexedDB as soon as it finishes, so a crash or closed tab loses at most the
 * segment being written. Recording stops with a visible warning (never silently) when space runs low.
 */
import type { Repository } from '../data/repository';
import { uuid } from '../core/util';

export const MIN_FREE_BYTES = 300 * 1024 * 1024;

export interface Segment { id: string; startedAt: number; endedAt: number }

export class SegmentedRecorder {
  private rec: MediaRecorder | null = null;
  private segStart = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private saving: Promise<void> = Promise.resolve();
  readonly segments: Segment[] = [];
  warning: string | null = null;
  stopped = false;

  constructor(private readonly stream: MediaStream, private readonly mimeType: string, private readonly bitrate: number, private readonly repo: Repository,
    private readonly prefix: string, private readonly matchId: string | null, private readonly clean: boolean, private readonly segmentMs = 5 * 60_000) {}

  async start() {
    if (!(await this.hasSpace())) { this.warning = 'Not enough free storage to record.'; this.stopped = true; return; }
    this.open();
  }

  private open() {
    if (this.stopped) return;
    const rec = new MediaRecorder(this.stream, { mimeType: this.mimeType, videoBitsPerSecond: this.bitrate, audioBitsPerSecond: 128_000 });
    const chunks: Blob[] = [];
    this.segStart = Date.now();
    const start = this.segStart;
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => { this.saving = this.saving.then(() => this.save(chunks, start, Date.now())); };
    rec.onerror = (e) => { this.warning = `Recording error: ${(e as unknown as { error?: Error }).error?.message ?? 'unknown'}`; };
    rec.start(1000);
    this.rec = rec;
    this.timer = setTimeout(() => this.rotate(), this.segmentMs);
  }

  private async rotate() {
    if (this.stopped) return;
    this.rec?.stop();
    if (!(await this.hasSpace())) { this.warning = 'Recording stopped: storage is almost full.'; this.stopped = true; return; }
    this.open();
  }

  private async save(chunks: Blob[], startedAt: number, endedAt: number) {
    if (!chunks.length) return;
    const blob = new Blob(chunks, { type: this.mimeType.split(';')[0] });
    const ts = new Date(startedAt);
    const p = (n: number) => String(n).padStart(2, '0');
    const name = `${this.prefix}_${ts.getFullYear()}${p(ts.getMonth() + 1)}${p(ts.getDate())}_${p(ts.getHours())}${p(ts.getMinutes())}${p(ts.getSeconds())}.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`;
    const id = uuid();
    try {
      await this.repo.saveRecording({ id, name, matchId: this.matchId, createdAt: startedAt, mimeType: blob.type, size: blob.size, durationMs: endedAt - startedAt, clean: this.clean, blob });
      this.segments.push({ id, startedAt, endedAt });
    } catch (e) {
      this.warning = `Could not save recording: ${(e as Error).message}`;
    }
  }

  private async hasSpace(): Promise<boolean> {
    try { const e = await navigator.storage?.estimate?.(); if (e?.quota != null) return (e.quota - (e.usage ?? 0)) > MIN_FREE_BYTES; } catch { /* unknown */ }
    return true;
  }

  /** Stops and resolves when the last segment is stored. */
  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.stopped = true;
    if (this.rec && this.rec.state !== 'inactive') {
      const done = new Promise<void>((r) => this.rec!.addEventListener('stop', () => r(), { once: true }));
      this.rec.stop();
      await done;
    }
    await this.saving;
  }

  get active(): boolean { return !this.stopped; }
}
