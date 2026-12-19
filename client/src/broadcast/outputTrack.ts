/*
 * Video track of the composited canvas for the encoder: exactly one output frame per composited picture.
 * Sampling the canvas with captureStream(fps) adds another clock, which repeats and skips frames.
 */
type Generator = MediaStreamTrack & { writable: WritableStream<VideoFrame> };
type CanvasTrack = MediaStreamTrack & { requestFrame?: () => void };

/** More than this is not late compositing but a different clock (camera switched, device clock reset). */
const MAX_LATE_US = 400_000;
/** After this many frames on a different clock, that clock is adopted. */
const ADOPT_AFTER = 15;

/**
 * Frame times on the page clock (microseconds) with the camera's own spacing, so a picture composited a little late
 * still plays at the moment the camera took it. Pictures without a camera time share the same scale.
 */
export class FrameTimes {
  private last = -Infinity;
  /** Camera clock minus page clock, smoothed. */
  private offset: number | null = null;
  private strange = 0;

  next(now: number, camera: number | null): number {
    const page = now * 1000;
    let t = page;
    if (camera != null) {
      const offset = camera - page;
      if (this.offset == null) this.offset = offset;
      if (Math.abs(offset - this.offset) < MAX_LATE_US) { this.strange = 0; this.offset += (offset - this.offset) * 0.02; t = camera - this.offset; }
      else if (++this.strange >= ADOPT_AFTER) { this.strange = 0; this.offset = offset; }
    }
    this.last = Math.max(Math.round(t), this.last + 1000);
    return this.last;
  }
}

export class OutputTrack {
  readonly track: MediaStreamTrack;
  readonly mode: 'camera timestamps' | 'one capture per frame' | 'timed capture';
  private writer: WritableStreamDefaultWriter<VideoFrame> | null = null;
  private times = new FrameTimes();

  constructor(private readonly canvas: HTMLCanvasElement, fps: number) {
    const G = (globalThis as { MediaStreamTrackGenerator?: new (o: { kind: 'video' }) => Generator }).MediaStreamTrackGenerator;
    if (G && typeof VideoFrame !== 'undefined') {
      try {
        const g = new G({ kind: 'video' });
        this.writer = g.writable.getWriter();
        this.track = g; this.mode = 'camera timestamps';
        return;
      } catch { this.writer = null; }
    }
    const manual = canvas.captureStream(0).getVideoTracks()[0] as CanvasTrack;
    if (typeof manual.requestFrame === 'function') { this.track = manual; this.mode = 'one capture per frame'; return; }
    manual.stop();
    this.track = canvas.captureStream(fps).getVideoTracks()[0]; this.mode = 'timed capture';
  }

  /** Sends the canvas as it is now. */
  push(now: number, cameraTimestamp: number | null) {
    if (this.writer) {
      const frame = new VideoFrame(this.canvas, { timestamp: this.times.next(now, cameraTimestamp), alpha: 'discard' });
      this.writer.write(frame).catch(() => frame.close());
    } else if (this.mode === 'one capture per frame') (this.track as CanvasTrack).requestFrame!();
  }

  stop() { void this.writer?.close().catch(() => undefined); this.writer = null; this.track.stop(); }
}
