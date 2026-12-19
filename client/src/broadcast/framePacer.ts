/**
 * Drift-free frame scheduler for the compositor.
 *
 * The compositor is driven by a timer, and timers fire late or early by several milliseconds. The previous
 * logic ticked once per frame interval and skipped a tick that arrived "too early", so a single early tick
 * dropped a whole frame and produced a 2x gap (33 ms, 33 ms, 67 ms ...). That uneven cadence is visible as
 * judder on every moving graphic. The pacer is instead polled several times per frame and releases a frame
 * when its slot on a fixed grid is reached, so jitter moves a frame by at most one poll period.
 */
export class FramePacer {
  private next = 0;
  private interval: number;

  constructor(fps: number) { this.interval = 1000 / fps; }

  get intervalMs(): number { return this.interval; }

  setFps(fps: number) { this.interval = 1000 / fps; }

  /**
   * How often the timer should poll: at least four polls per frame, between 4 and 8 ms. A frame can only be late by
   * one poll period plus timer jitter, so a short period keeps even 24/15 fps output evenly spaced. A worker message
   * every few milliseconds is negligible next to the frame itself.
   */
  get pollMs(): number { return Math.max(4, Math.min(8, Math.floor(this.interval / 4))); }

  /** True when a frame should be drawn now. Calling it again within the same slot returns false. */
  due(now: number): boolean {
    if (now + 0.5 < this.next) return false;
    // More than a whole frame late (tab stalled, GC pause): resynchronise instead of bursting to catch up.
    this.next = now - this.next > this.interval ? now + this.interval : this.next + this.interval;
    return true;
  }
}

/** A camera that delivered nothing for this long is treated as stalled and the timer takes over. */
const CAMERA_STALL_MS = 200;

const RATE_WINDOW_MS = 2000;
const COMMON_RATES = [15, 24, 25, 30];

/** Follows the real camera rate and picks which camera frames go on air, always evenly spaced. */
export class CameraClock {
  private last = -Infinity;
  private windowStart = 0;
  private count = 0;
  private index = 0;
  /** Camera frames per second, counted over two seconds so late callbacks do not disturb it. */
  fps = 30;

  alive(now: number): boolean { return now - this.last < CAMERA_STALL_MS; }

  private get nominal(): number {
    return COMMON_RATES.find((r) => Math.abs(r - this.fps) < (r === 30 ? 2 : 0.6)) ?? this.fps;
  }
  /**
   * Every n-th camera frame. 20 fps out of a 30 fps camera would alternate short and long gaps (judder),
   * so the nearest even division is used instead.
   */
  private stride(fpsLimit: number): number { return Math.max(1, Math.round(this.nominal / fpsLimit)); }
  /** Pictures per second that go on air now. */
  outputFps(fpsLimit: number): number { return Math.round(this.nominal / this.stride(fpsLimit)); }
  /** Rate for the encoder. A camera slowed down by poor light may recover, so it does not lower the stream's rate. */
  streamFps(fpsLimit: number): number {
    const camera = this.nominal < 22 ? 30 : this.nominal;
    return Math.round(camera / Math.max(1, Math.round(camera / fpsLimit)));
  }

  /** Call for each camera frame; true when it should be composited. */
  frame(now: number, fpsLimit: number): boolean {
    if (!this.alive(now)) { this.windowStart = now; this.count = 0; }
    else if (++this.count && now - this.windowStart >= RATE_WINDOW_MS) {
      this.fps = (this.count * 1000) / (now - this.windowStart);
      this.windowStart = now; this.count = 0;
    }
    this.last = now;
    return this.index++ % this.stride(fpsLimit) === 0;
  }
}
