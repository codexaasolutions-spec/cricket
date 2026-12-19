/*
 * Builds the whole broadcast pipeline in the browser (port of BroadcastEngine.kt):
 *
 *   camera (getUserMedia) ─→ canvas compositor (+ broadcast graphics) ─→ MediaRecorder ─→ gateway ─→ RTMPS (Facebook)
 *   microphone ─→ WebAudio (mute + level meter) ────────────────────────┘          └─→ local recording (IndexedDB)
 *
 * The preview IS the output canvas, so what the operator sees is exactly what viewers get.
 */
import { ImageRegistry, type OverlayComposer } from '../core/overlay';
import { OverlayLayer } from './overlayLayer';
import { Observable, streamBitrate, streamFps, streamHeight, streamWidth, type StreamPrefs } from '../data/settings';
import type { Repository } from '../data/repository';
import { IngestClient, type IngestStats, type StreamState } from './ingest';
import { SegmentedRecorder } from './recorder';
import { CameraClock, FramePacer } from './framePacer';
import { OutputTrack } from './outputTrack';
import { ReplayBuffer, ReplayPlayer } from './replay';
import { ReplayArchive, archiveTime } from './replayArchive';
import { ReplayDeck } from './replayDeck';
import { healthSnapshot, isCritical, isHot, pickRecorderMime, startPressureObserver, type HealthSnapshot } from './health';
import type { AiAssistant } from './ai';

export interface EngineStatus {
  cameraOn: boolean;
  streamState: StreamState;
  streamMessage: string | null;
  bitrateKbps: number;
  targetKbps: number;
  droppedFrames: number;
  queuedKb: number;
  uplinkBacklogKb: number;
  reconnects: number;
  fps: number;
  audioDb: number;
  hasAudio: boolean;
  recording: boolean;
  recordingWarning: string | null;
  health: HealthSnapshot | null;
  liveSinceMs: number;
  error: string | null;
  zoomRatio: number; minZoom: number; maxZoom: number;
  torchAvailable: boolean;
  exposure: { min: number; max: number; step: number; value: number } | null;
  focusSupported: boolean;
  /** True while an instant replay is on air. */
  replaying: boolean;
  /** Seconds of video available for a replay right now. */
  replaySeconds: number;
}

const initialStatus = (): EngineStatus => ({
  cameraOn: false, streamState: 'IDLE', streamMessage: null, bitrateKbps: 0, targetKbps: 0, droppedFrames: 0, queuedKb: 0, uplinkBacklogKb: 0, reconnects: 0, fps: 0,
  audioDb: -90, hasAudio: false, recording: false, recordingWarning: null, health: null, liveSinceMs: 0, error: null, zoomRatio: 1, minZoom: 1, maxZoom: 1,
  torchAvailable: false, exposure: null, focusSupported: false, replaying: false, replaySeconds: 0,
});

type Caps = MediaTrackCapabilities & { zoom?: { min: number; max: number; step: number }; torch?: boolean; exposureCompensation?: { min: number; max: number; step: number }; focusMode?: string[]; pointsOfInterest?: unknown };

/** Timer that keeps ticking in background tabs (worker timers are not throttled like rAF). */
function workerTicker(intervalMs: number, tick: () => void): { stop(): void; setInterval(ms: number): void } {
  try {
    const src = `let t=null;onmessage=e=>{clearInterval(t);if(e.data>0)t=setInterval(()=>postMessage(0),e.data)}`;
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const w = new Worker(url);
    URL.revokeObjectURL(url);
    w.onmessage = tick;
    w.postMessage(intervalMs);
    return { stop: () => { w.postMessage(0); w.terminate(); }, setInterval: (ms) => w.postMessage(ms) };
  } catch {
    let timer = setInterval(tick, intervalMs);
    return { stop: () => clearInterval(timer), setInterval: (ms) => { clearInterval(timer); timer = setInterval(tick, ms); } };
  }
}

export class BroadcastEngine {
  readonly status = new Observable<EngineStatus>(initialStatus());
  readonly canvas: HTMLCanvasElement;
  readonly images = new ImageRegistry();
  /** Event labels with wall-clock time, for cutting highlight clips from the recording. */
  readonly highlightMarks: { label: string; at: number }[] = [];
  private ctx: CanvasRenderingContext2D;
  private overlay: OverlayLayer;
  private cleanCanvas: HTMLCanvasElement | null = null;
  private cleanStream: MediaStream | null = null;
  private video: HTMLVideoElement;
  private camStream: MediaStream | null = null;
  private micStream: MediaStream | null = null;
  private audioCtx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private audioDest: MediaStreamAudioDestinationNode | null = null;
  private outStream: MediaStream | null = null;
  private ticker: ReturnType<typeof workerTicker> | null = null;
  private ingest: IngestClient | null = null;
  private recorder: SegmentedRecorder | null = null;
  private cleanRecorder: SegmentedRecorder | null = null;
  private frames = 0;
  private fpsWindowStart = performance.now();
  private renderedFps = 0;
  private slowTicks = 0;
  private fpsLimit: number;
  private pacer: FramePacer;
  private clock = new CameraClock();
  private frameCallback = 0;
  private frameReader: ReadableStreamDefaultReader<VideoFrame> | null = null;
  private frameSource: 'camera track' | 'video element' | 'timer' = 'timer';
  private output: OutputTrack | null = null;
  private replayBuffer = new ReplayBuffer();
  private replayPlayer: ReplayPlayer | null = null;
  /** Whole-match replay video and its player. */
  readonly archive: ReplayArchive;
  readonly deck: ReplayDeck;
  private currentBitrate: number;
  private stableTicks = 0;
  private lastBitrateChange = 0;
  private overloaded = false;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private muted = false;
  private ticking = false;
  private cameraStart: Promise<void> | null = null;
  private released = false;
  private slowStreak = 0;
  private healthyStreak = 0;
  /** Publishes only real changes: every notification re-renders the whole studio screen. */
  private set(p: Partial<EngineStatus>) {
    const cur = this.status.value as unknown as Record<string, unknown>;
    let changed = false;
    for (const [k, v] of Object.entries(p)) {
      const old = cur[k];
      if (old === v || (typeof v === 'object' && v !== null && typeof old === 'object' && old !== null && JSON.stringify(old) === JSON.stringify(v))) continue;
      changed = true; break;
    }
    if (changed) this.status.set({ ...this.status.value, ...p });
  }

  constructor(private readonly composer: OverlayComposer, private prefs: StreamPrefs, private readonly repo: Repository, private readonly ai: AiAssistant | null, private readonly matchId: string | null) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = streamWidth(prefs);
    this.canvas.height = streamHeight(prefs);
    this.ctx = this.canvas.getContext('2d', { alpha: false })!;
    this.overlay = new OverlayLayer(this.images);
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.setAttribute('playsinline', '');
    this.fpsLimit = streamFps(prefs);
    this.pacer = new FramePacer(this.fpsLimit);
    this.currentBitrate = streamBitrate(prefs);
    this.archive = new ReplayArchive(matchId ?? 'no-match', this.canvas.width, this.canvas.height);
    this.deck = new ReplayDeck(this.archive, (on, slow) => {
      this.composer.setReplay(on, performance.now(), on && slow);
      this.set({ replaying: on });
    });
    Object.defineProperty(this.canvas, 'broadcastDiagnostics', { get: () => this.diagnostics() });
    startPressureObserver();
  }

  get outputWidth() { return this.canvas.width; }
  get outputHeight() { return this.canvas.height; }
  /** A separate muted monitor can share the existing camera stream without opening another camera. */
  get cameraStream(): MediaStream | null { return this.camStream; }
  diagnostics() {
    return { at: new Date().toISOString(), matchId: this.matchId, score: this.composer.broadcastData?.scoreText,
      state: this.status.value, output: { width: this.outputWidth, height: this.outputHeight }, camera: this.cameraDiagnostics(),
      graphics: { rasterizations: this.overlay.rasterizations, cacheHits: this.overlay.cacheHits, lastRenderMs: this.overlay.lastRenderMs, version: this.composer.version } };
  }

  private cameraDiagnostics() {
    const { width, height, frameRate, facingMode } = this.camTrack?.getSettings() ?? {};
    return { width, height, frameRate, facingMode, measuredFps: Math.round(this.clock.fps * 10) / 10, frameSource: this.frameSource, output: this.output?.mode };
  }

  /** Opens the camera + microphone and starts the compositor; preview only, nothing is sent yet. */
  async startCamera(): Promise<void> {
    if (this.released) throw new Error('Broadcast engine has been released');
    if (this.status.value.cameraOn) return;
    if (this.cameraStart) return this.cameraStart;
    this.cameraStart = this.openCamera();
    try { await this.cameraStart; } finally { this.cameraStart = null; }
  }

  private async openCamera(): Promise<void> {
    const p = this.prefs;
    const w = streamWidth(p), h = streamHeight(p);
    const landscapeSensor = (p.extraRotation === 90 || p.extraRotation === 270) ? h >= w : w >= h;
    const video: MediaTrackConstraints = {
      width: { ideal: landscapeSensor ? Math.max(w, h) : Math.min(w, h) }, height: { ideal: landscapeSensor ? Math.min(w, h) : Math.max(w, h) },
      // Always the sensor's normal 30 fps: asking for e.g. 25 makes the browser drop frames unevenly. Lower output rates divide it evenly.
      frameRate: { ideal: 30, max: 30 },
      ...(p.cameraId ? { deviceId: { exact: p.cameraId } } : { facingMode: p.useFrontCamera ? 'user' : 'environment' }),
    };
    try {
      this.camStream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    } catch (e) {
      // A saved camera id may no longer exist (other device / unplugged): fall back to any camera.
      if (p.cameraId && (e as Error).name === 'OverconstrainedError') this.camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: p.useFrontCamera ? 'user' : 'environment' }, audio: false });
      else { this.set({ error: `Camera could not start: ${cameraError(e)}` }); throw e; }
    }
    if (this.released) { this.camStream.getTracks().forEach((track) => track.stop()); this.camStream = null; return; }
    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: { ...(p.preferredMicId ? { deviceId: { exact: p.preferredMicId } } : {}), channelCount: p.audioStereo ? 2 : 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true, sampleRate: 48000 },
      });
    } catch (e) {
      this.micStream = null;
      this.set({ error: `Microphone unavailable (${cameraError(e)}) — the stream will have silent audio.` });
    }
    if (this.released) {
      for (const track of [...(this.camStream?.getTracks() ?? []), ...(this.micStream?.getTracks() ?? [])]) track.stop();
      this.camStream = null; this.micStream = null;
      return;
    }
    this.video.srcObject = this.camStream;
    await this.video.play().catch(() => undefined);
    this.setupAudio();
    this.readCapabilities();
    this.output = new OutputTrack(this.canvas, streamFps(p));
    this.outStream = new MediaStream([this.output.track]);
    if (this.audioDest) for (const t of this.audioDest.stream.getAudioTracks()) this.outStream.addTrack(t);
    await document.fonts?.ready;
    this.fpsWindowStart = performance.now();
    void this.archive.load();
    this.watchCameraFrames();
    this.ticker = workerTicker(this.pacer.pollMs, () => this.onTimer());
    this.statsTimer = setInterval(() => void this.tick(), 1000);
    this.set({ cameraOn: true, hasAudio: this.micStream != null, targetKbps: Math.round(this.currentBitrate / 1000) });
  }

  private setupAudio() {
    if (!this.micStream) return;
    try {
      const ac = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
      const src = ac.createMediaStreamSource(this.micStream);
      this.gain = ac.createGain();
      this.analyser = ac.createAnalyser();
      this.analyser.fftSize = 1024;
      this.audioDest = ac.createMediaStreamDestination();
      this.audioDest.channelCount = this.prefs.audioStereo ? 2 : 1;
      src.connect(this.gain); this.gain.connect(this.analyser); this.gain.connect(this.audioDest);
      this.audioCtx = ac;
    } catch { this.audioCtx = null; }
  }

  /** Must be called from a user gesture on some browsers (autoplay policy). */
  async resumeAudio() { try { await this.audioCtx?.resume(); } catch { /* ignore */ } }

  private get camTrack(): MediaStreamTrack | null { return this.camStream?.getVideoTracks()[0] ?? null; }

  private readCapabilities() {
    const t = this.camTrack;
    if (!t?.getCapabilities) return;
    const c = t.getCapabilities() as Caps;
    const s = t.getSettings() as MediaTrackSettings & { zoom?: number; exposureCompensation?: number };
    this.set({
      minZoom: c.zoom?.min ?? 1, maxZoom: c.zoom?.max ?? 1, zoomRatio: s.zoom ?? c.zoom?.min ?? 1,
      torchAvailable: c.torch === true,
      exposure: c.exposureCompensation ? { ...c.exposureCompensation, value: s.exposureCompensation ?? 0 } : null,
      focusSupported: !!c.focusMode?.includes('single-shot') || c.pointsOfInterest != null,
    });
  }

  async setZoom(ratio: number) {
    try { await this.camTrack?.applyConstraints({ advanced: [{ zoom: ratio } as MediaTrackConstraintSet] }); this.set({ zoomRatio: ratio }); } catch { /* unsupported */ }
  }
  async setTorch(on: boolean) { try { await this.camTrack?.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] }); } catch { /* unsupported */ } }
  async setExposure(v: number) {
    try { await this.camTrack?.applyConstraints({ advanced: [{ exposureCompensation: v } as MediaTrackConstraintSet] }); const e = this.status.value.exposure; if (e) this.set({ exposure: { ...e, value: v } }); } catch { /* unsupported */ }
  }
  /** Tap-to-focus/expose at normalised preview coordinates (where supported). */
  async focusAt(nx: number, ny: number) {
    try { await this.camTrack?.applyConstraints({ advanced: [{ pointsOfInterest: [{ x: nx, y: ny }], focusMode: 'single-shot', exposureMode: 'single-shot' } as MediaTrackConstraintSet] }); } catch { /* unsupported */ }
  }
  setMuted(m: boolean) { this.muted = m; if (this.gain) this.gain.gain.value = m ? 0 : 1; }

  /* ---------------------------------------------------------------- compositor */

  private drawCamera(g: CanvasRenderingContext2D, v: HTMLVideoElement | VideoFrame, W: number, H: number) {
    const [vw, vh] = v instanceof HTMLVideoElement ? [v.videoWidth, v.videoHeight] : [v.displayWidth, v.displayHeight];
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    if (!vw || !vh) return;
    const rot = this.prefs.extraRotation;
    const sw = rot % 180 ? vh : vw, sh = rot % 180 ? vw : vh; // source size after rotation
    const scale = Math.max(W / sw, H / sh); // cover (crop), like the Android GL renderer
    g.save();
    g.translate(W / 2, H / 2);
    g.rotate((rot * Math.PI) / 180);
    g.drawImage(v, -(vw * scale) / 2, -(vh * scale) / 2, vw * scale, vh * scale);
    g.restore();
  }

  /**
   * The camera is the master clock: each camera frame is composited once, when it arrives. Compositing on an independent
   * timer showed some camera frames twice and skipped others although the frame rate looked perfect - visible as shaking.
   */
  private watchCameraFrames() {
    if (this.readCameraTrack()) return;
    const v = this.video;
    if (typeof v.requestVideoFrameCallback !== 'function') return;
    this.frameSource = 'video element';
    const onFrame = (_now: number, meta: VideoFrameCallbackMetadata) => {
      if (this.released) return;
      this.frameCallback = v.requestVideoFrameCallback(onFrame);
      this.onCameraFrame(v, meta.captureTime != null ? meta.captureTime * 1000 : null);
    };
    this.frameCallback = v.requestVideoFrameCallback(onFrame);
  }

  /**
   * Best source: every frame straight from the camera track, not tied to the screen refresh. Only used where VideoFrame
   * knows its rotation; older Android browsers would hand out sideways or upside-down pictures.
   */
  private readCameraTrack(): boolean {
    const Processor = (globalThis as { MediaStreamTrackProcessor?: new (o: { track: MediaStreamTrack; maxBufferSize?: number }) => { readable: ReadableStream<VideoFrame> } }).MediaStreamTrackProcessor;
    const track = this.camTrack;
    if (!Processor || !track || typeof VideoFrame === 'undefined' || !('rotation' in VideoFrame.prototype)) return false;
    let reader: ReadableStreamDefaultReader<VideoFrame>;
    try { reader = new Processor({ track, maxBufferSize: 3 }).readable.getReader(); } catch { return false; }
    this.frameReader = reader;
    this.frameSource = 'camera track';
    void (async () => {
      for (;;) {
        const { value: frame, done } = await reader.read();
        if (done || !frame) break;
        try { if (!this.released) this.onCameraFrame(frame, frame.timestamp); } finally { frame.close(); }
      }
    })().catch(() => undefined); // the timer keeps drawing from the video element
    return true;
  }

  private onCameraFrame(source: HTMLVideoElement | VideoFrame, timestamp: number | null) {
    const now = performance.now();
    if (!this.clock.frame(now, this.fpsLimit)) return;
    // Never put a sideways picture on air: if the raw frame disagrees with the player about orientation, trust the player.
    const { videoWidth: w, videoHeight: h } = this.video;
    const sideways = !(source instanceof HTMLVideoElement) && w > 0 && (w >= h) !== (source.displayWidth >= source.displayHeight);
    this.renderFrame(now, sideways ? this.video : source, timestamp);
  }

  /** Keeps the clean camera picture for replays. The canvas holds it at this moment, before any graphics. */
  private archivePicture(now: number, timestamp: number | null) {
    const weak = this.overloaded || this.prefs.lowEndMode;
    if (this.archive.supported) this.archive.capture(this.canvas, now, timestamp, weak);
    else if (!weak) this.replayBuffer.capture(this.canvas, now);
  }

  /** Keeps picture and graphics running when no camera frames arrive (hidden tab, camera stall, old browser). */
  private onTimer() {
    const now = performance.now();
    if (!this.clock.alive(now) && this.pacer.due(now)) this.renderFrame(now);
  }

  private renderFrame(now: number, source: HTMLVideoElement | VideoFrame = this.video, timestamp: number | null = null) {
    const W = this.canvas.width, H = this.canvas.height;
    const t0 = performance.now();
    const replaying = this.replayPlayer != null && this.replayPlayer.active;
    if (replaying) {
      if (!this.replayPlayer!.draw(this.ctx, W, H, now)) this.endReplay(now);
    } else {
      if (this.replayPlayer) this.endReplay(now);
      this.drawCamera(this.ctx, source, W, H);
      // Play goes on during a replay, so the live picture is archived first and the replay drawn over it.
      this.archivePicture(now, timestamp);
      if (this.deck.state.value.onAir) this.deck.draw(this.ctx, W, H, now);
    }
    if (this.cleanCanvas) {
      const cg = this.cleanCanvas.getContext('2d')!;
      cg.drawImage(this.canvas, 0, 0);
    }
    try { this.overlay.draw(this.ctx, this.composer, W, H, now); } catch (e) {
      const error = `Graphics error: ${(e as Error).message}`;
      if (this.status.value.error !== error) this.set({ error });
    }
    this.ai?.analyse(this.video, this.video.videoWidth, this.video.videoHeight, now);
    this.output?.push(now, timestamp);
    const took = performance.now() - t0;
    if (took > 1000 / this.fpsLimit) this.slowTicks++;
    this.frames++;
  }

  /* ---------------------------------------------------------------- live */

  /** Starts the gateway upload (when `stream` is given) and/or local recording. */
  async goLive(stream: { gateway: string; serverUrl: string; streamKey: string; accessCode: string | null } | null, record: boolean): Promise<void> {
    if (!this.outStream) throw new Error('Camera is not running');
    const mime = pickRecorderMime();
    if (!mime) { this.set({ error: 'This browser cannot record video. Use Chrome, Edge, Firefox or Safari 14.1+.' }); return; }
    await this.resumeAudio();
    this.currentBitrate = streamBitrate(this.prefs);
    this.highlightMarks.length = 0;
    const p = this.prefs;
    if (stream) {
      this.ingest = new IngestClient(stream.gateway, this.outStream, mime, {
        serverUrl: stream.serverUrl, streamKey: stream.streamKey, accessCode: stream.accessCode, width: streamWidth(p), height: streamHeight(p), fps: this.clock.streamFps(streamFps(p)),
        videoBitrate: this.currentBitrate, audioBitrate: 128_000, audioChannels: p.audioStereo ? 2 : 1, hasAudio: this.audioDest != null,
      }, {
        onState: (s, msg) => this.set({ streamState: s, streamMessage: msg, liveSinceMs: s === 'LIVE' && this.status.value.liveSinceMs === 0 ? Date.now() : s === 'STOPPED' ? 0 : this.status.value.liveSinceMs }),
        onStats: (st) => this.onStats(st),
      });
      this.ingest.start();
    }
    if (record) {
      this.recorder = new SegmentedRecorder(this.outStream, mime, this.currentBitrate, this.repo, 'PocketCricket', this.matchId, false);
      await this.recorder.start();
      if (p.recordCleanFeed && !p.lowEndMode) {
        this.cleanCanvas = document.createElement('canvas');
        this.cleanCanvas.width = this.canvas.width; this.cleanCanvas.height = this.canvas.height;
        // Clean feed = camera only: draw the camera before graphics each frame.
        const cleanStream = this.cleanCanvas.captureStream(streamFps(p));
        this.cleanStream = cleanStream;
        if (this.audioDest) for (const t of this.audioDest.stream.getAudioTracks()) cleanStream.addTrack(t.clone());
        this.cleanRecorder = new SegmentedRecorder(cleanStream, mime, this.currentBitrate, this.repo, 'PocketCricket_clean', this.matchId, true);
        await this.cleanRecorder.start();
      }
    }
    this.set({ recording: record, streamState: stream ? 'CONNECTING' : 'IDLE', targetKbps: Math.round(this.currentBitrate / 1000), liveSinceMs: stream ? 0 : Date.now(), error: null });
  }

  private onStats(st: IngestStats) {
    this.set({ bitrateKbps: Math.round(st.bitrateBps / 1000), droppedFrames: st.droppedVideoFrames + (this.ingest?.droppedChunks ?? 0), queuedKb: Math.round(st.queuedBytes / 1024), reconnects: st.reconnects });
  }

  /** About once a second: stats, adaptive bitrate, overload protection (port of BroadcastEngine.tick). */
  private async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
    const now = performance.now();
    const secs = (now - this.fpsWindowStart) / 1000;
    this.renderedFps = this.frames / Math.max(0.001, secs);
    // Overload protection: if frames take longer than the budget for several seconds, lower the frame rate.
    // A camera that itself slows down (low light) is not an overloaded phone.
    const slow = this.slowTicks / Math.max(1, this.frames) > 0.3 || this.renderedFps < Math.min(this.fpsLimit, this.clock.outputFps(this.fpsLimit)) * 0.7;
    this.frames = 0; this.slowTicks = 0; this.fpsWindowStart = now;
    if (slow) { this.healthyStreak = 0; this.slowStreak++; if (this.slowStreak >= 3) this.overloaded = true; }
    else { this.slowStreak = 0; this.healthyStreak++; if (this.healthyStreak >= 5) this.overloaded = false; }
    const health = await healthSnapshot(this.overloaded);
    const target = streamFps(this.prefs);
    const fpsLimit = isCritical(health) ? Math.min(target, 15) : isHot(health) ? Math.min(target, 20) : target;
    if (fpsLimit !== this.fpsLimit) { this.fpsLimit = fpsLimit; this.pacer.setFps(fpsLimit); this.ticker?.setInterval(this.pacer.pollMs); }
    const ing = this.ingest;
    if (ing && this.prefs.adaptiveBitrate && ing.state === 'LIVE') {
      const max = streamBitrate(this.prefs);
      const oneSecondBytes = this.currentBitrate / 8;
      const backlog = (ing.lastStats?.queuedBytes ?? 0) + ing.uplinkBacklog;
      const sinceChange = Date.now() - this.lastBitrateChange;
      if (backlog > oneSecondBytes && sinceChange > 8000) {
        this.currentBitrate = Math.max(400_000, Math.round(this.currentBitrate * 0.8)); this.stableTicks = 0; this.lastBitrateChange = Date.now(); ing.setBitrate(this.currentBitrate);
      } else if (backlog < oneSecondBytes / 8) {
        if (++this.stableTicks >= 15 && this.currentBitrate < max && sinceChange > 15_000) {
          this.currentBitrate = Math.min(max, Math.round(this.currentBitrate * 1.1)); this.stableTicks = 0; this.lastBitrateChange = Date.now(); ing.setBitrate(this.currentBitrate);
        }
      }
      if (isHot(health) && this.currentBitrate > max * 0.7 && sinceChange > 8000) { this.currentBitrate = Math.round(max * 0.7); this.lastBitrateChange = Date.now(); ing.setBitrate(this.currentBitrate); }
    }
    let audioDb = -90;
    if (this.analyser && !this.muted) {
      const buf = new Float32Array(this.analyser.fftSize);
      this.analyser.getFloatTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v));
      audioDb = peak > 0 ? Math.max(-90, 20 * Math.log10(peak)) : -90;
    }
    this.set({
      fps: this.renderedFps, audioDb, health, targetKbps: Math.round(this.currentBitrate / 1000), uplinkBacklogKb: Math.round((ing?.uplinkBacklog ?? 0) / 1024),
      recordingWarning: this.recorder?.warning ?? this.cleanRecorder?.warning ?? null,
      recording: this.recorder != null && !this.recorder.stopped,
      replaySeconds: Math.floor(this.archive.range ? (this.archive.range.to - this.archive.range.from) / 1000 : this.replayBuffer.seconds),
    });
    } catch (error) { this.set({ error: `Broadcast health check failed: ${(error as Error).message}` }); }
    finally { this.ticking = false; }
  }

  /**
   * Puts the last `seconds` of camera video on air again, at `speed` (1 = normal, 0.5 = slow motion), with a REPLAY tag.
   * Returns false when there is not enough video buffered yet.
   */
  startReplay(seconds = 8, speed = 1): boolean {
    if (this.released || !this.status.value.cameraOn) return false;
    if (this.archive.supported) {
      const now = archiveTime();
      return (this.archive.range?.from ?? now) < now - 1500 && this.deck.playOnAir({ from: now - seconds * 1000, to: now }, '', speed);
    }
    const frames = this.replayBuffer.last(seconds);
    if (frames.length < 8) return false;
    this.replayPlayer?.finish();
    const now = performance.now();
    this.replayPlayer = new ReplayPlayer(frames, speed, now);
    this.composer.setReplay(true, now, speed < 1);
    this.set({ replaying: true });
    return true;
  }

  stopReplay() { this.deck.setOnAir(false); if (this.replayPlayer) this.endReplay(performance.now()); }

  private endReplay(now: number) {
    this.replayPlayer?.finish();
    this.replayPlayer = null;
    this.composer.setReplay(false, now, false);
    this.set({ replaying: false });
  }

  markHighlight(label: string) {
    if (this.recorder && !this.recorder.stopped) this.highlightMarks.push({ label, at: Date.now() });
  }

  get recordedSegments() { return this.recorder?.segments ?? []; }

  async stopLive(): Promise<void> {
    this.ingest?.stop(); this.ingest = null;
    const r = this.recorder, cr = this.cleanRecorder;
    this.recorder = null; this.cleanRecorder = null;
    this.cleanCanvas = null;
    await Promise.all([r?.stop(), cr?.stop()]);
    for (const track of this.cleanStream?.getTracks() ?? []) track.stop();
    this.cleanStream = null;
    this.set({ streamState: 'STOPPED', recording: false, bitrateKbps: 0, liveSinceMs: 0, streamMessage: null });
  }

  get isLive(): boolean { const s = this.status.value.streamState; return s === 'LIVE' || s === 'CONNECTING' || s === 'RECONNECTING' || this.status.value.recording; }

  async release(): Promise<void> {
    if (this.released) return;
    this.released = true;
    await this.stopLive();
    this.ticker?.stop(); this.ticker = null;
    void this.frameReader?.cancel().catch(() => undefined); this.frameReader = null;
    if (this.frameCallback) this.video.cancelVideoFrameCallback(this.frameCallback);
    this.output?.stop(); this.output = null;
    this.replayPlayer?.finish(); this.replayPlayer = null; this.replayBuffer.clear();
    this.deck.close(); void this.archive.close();
    if (this.statsTimer) clearInterval(this.statsTimer);
    for (const t of [...(this.camStream?.getTracks() ?? []), ...(this.micStream?.getTracks() ?? [])]) t.stop();
    this.camStream = null; this.micStream = null;
    for (const track of this.outStream?.getTracks() ?? []) track.stop();
    this.outStream = null;
    void this.audioCtx?.close().catch(() => undefined); this.audioCtx = null;
    this.video.srcObject = null;
    this.gain = null; this.analyser = null; this.audioDest = null;
    this.overlay.release(); this.images.clear();
    this.status.set(initialStatus());
  }
}

export function cameraError(e: unknown): string {
  const n = (e as Error)?.name;
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'permission denied';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'no matching camera/microphone found';
  if (n === 'NotReadableError') return 'the device is in use by another app';
  return (e as Error)?.message ?? String(e);
}
