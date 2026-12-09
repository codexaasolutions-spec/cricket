/*
 * AI assistant (port of AiAssistant.kt): runs the BoundaryDetector in a Web Worker on a 192x108
 * greyscale copy of the camera. Suggestions are only shown to the scorer — nothing is scored without
 * a human tap. Every suggestion and the scorer's decision is kept for review.
 */
import { ClipBuffer, LumaFrame, formatZones, parseZones, rgbaToLuma, type Suggestion, type Zone } from '../core/ai/detector';
import type { DetectorIn, DetectorOut } from '../core/ai/worker';
import { Observable } from '../data/settings';

export interface ReviewedSuggestion { suggestion: Suggestion; decision: 'FOUR' | 'SIX' | 'REJECTED' | null; decidedAt: number | null }

export const AI_W = 192;
export const AI_H = 108;

export class AiAssistant {
  enabled = false;
  readonly pending = new Observable<Suggestion | null>(null);
  readonly history = new Observable<ReviewedSuggestion[]>([]);
  readonly clips = new ClipBuffer(90);
  framesAnalysed = 0;
  avgMs = 0;
  private worker: Worker | null = null;
  private canvas: OffscreenCanvas | HTMLCanvasElement | null = null;
  private lastAt = 0;

  constructor(zones: Zone[], minConfidence: number) {
    try {
      this.worker = new Worker(new URL('../core/ai/worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<DetectorOut>) => {
        const m = e.data;
        if (m.kind === 'suggestion') {
          this.pending.set(m.suggestion);
          this.history.set([...this.history.value, { suggestion: m.suggestion, decision: null, decidedAt: null }].slice(-100));
        } else if (m.kind === 'stats') this.avgMs = m.avgMs;
      };
    } catch { this.worker = null; }
    this.updateConfig(zones, minConfidence);
  }

  get available(): boolean { return this.worker != null; }

  updateConfig(zones: Zone[], minConfidence: number) {
    this.worker?.postMessage({ kind: 'config', config: { zones, minConfidence } } satisfies DetectorIn);
  }

  /** Called by the compositor with the current camera frame (throttled to ~15 fps). */
  analyse(source: CanvasImageSource, srcW: number, srcH: number, nowMs: number) {
    if (!this.enabled || !this.worker || nowMs - this.lastAt < 66 || srcW === 0 || srcH === 0) return;
    this.lastAt = nowMs;
    if (!this.canvas) this.canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(AI_W, AI_H) : Object.assign(document.createElement('canvas'), { width: AI_W, height: AI_H });
    const g = this.canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
    // 16:9 centre crop, as on Android.
    const cropH = Math.min(srcH, (srcW * 9) / 16);
    g.drawImage(source, 0, (srcH - cropH) / 2, srcW, cropH, 0, 0, AI_W, AI_H);
    const luma = rgbaToLuma(g.getImageData(0, 0, AI_W, AI_H).data, AI_W, AI_H);
    this.framesAnalysed++;
    this.clips.add(new LumaFrame(AI_W, AI_H, luma.slice(), nowMs));
    this.worker.postMessage({ kind: 'frame', width: AI_W, height: AI_H, buffer: luma.buffer as ArrayBuffer, timestampMs: nowMs } satisfies DetectorIn, [luma.buffer as ArrayBuffer]);
  }

  /** Records the scorer's decision. */
  decide(s: Suggestion, decision: 'FOUR' | 'SIX' | 'REJECTED') {
    if (this.pending.value === s) this.pending.set(null);
    this.history.set(this.history.value.map((h) => (h.suggestion === s && h.decision == null ? { ...h, decision, decidedAt: Date.now() } : h)));
  }

  reset() { this.worker?.postMessage({ kind: 'reset' } satisfies DetectorIn); this.pending.set(null); }
  release() { this.worker?.terminate(); this.worker = null; }

  static parseZones = parseZones;
  static formatZones = formatZones;
}

/** Greyscale ImageData of a stored frame, for the review flipbook. */
export function lumaToImageData(f: LumaFrame): ImageData {
  const img = new ImageData(f.width, f.height);
  for (let i = 0; i < f.data.length; i++) { const v = f.data[i]; img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255; }
  return img;
}
