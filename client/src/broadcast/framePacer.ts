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
