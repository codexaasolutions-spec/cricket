/// <reference lib="webworker" />
// Web Worker running the BoundaryDetector off the main thread. Receives 192x108 luma frames
// (transferred ArrayBuffers) and posts back suggestions only — it never touches the score.
import { BoundaryDetector, LumaFrame, detectorConfig, type DetectorConfig, type Suggestion } from './detector';

export type DetectorIn =
  | { kind: 'config'; config: Partial<DetectorConfig> & { zones: DetectorConfig['zones'] } }
  | { kind: 'frame'; width: number; height: number; buffer: ArrayBuffer; timestampMs: number }
  | { kind: 'reset' };
export type DetectorOut = { kind: 'suggestion'; suggestion: Suggestion } | { kind: 'stats'; frames: number; avgMs: number };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let detector = new BoundaryDetector(detectorConfig({ zones: [] }));
let frames = 0, totalMs = 0;

ctx.onmessage = (e: MessageEvent<DetectorIn>) => {
  const m = e.data;
  if (m.kind === 'config') detector.updateConfig(detectorConfig(m.config));
  else if (m.kind === 'reset') { detector.reset(); }
  else if (m.kind === 'frame') {
    const t0 = performance.now();
    const s = detector.process(new LumaFrame(m.width, m.height, new Uint8Array(m.buffer), m.timestampMs));
    totalMs += performance.now() - t0; frames++;
    if (s) ctx.postMessage({ kind: 'suggestion', suggestion: s } satisfies DetectorOut);
    if (frames % 150 === 0) { ctx.postMessage({ kind: 'stats', frames, avgMs: totalMs / frames } satisfies DetectorOut); }
  }
};
