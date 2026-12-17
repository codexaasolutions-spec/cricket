/*
 * Browser → gateway video uplink. MediaRecorder chunks of the composited canvas (+ microphone) are
 * sent over a WebSocket; the gateway transcodes to H.264/AAC and publishes RTMPS. The state shown to
 * the user is the gateway's real publisher state: LIVE only after the destination accepted the stream
 * (NetStream.Publish.Start). If the gateway link drops, the client reconnects and starts a new session.
 */
import { gatewayWs } from '../app/gateway';

export type StreamState = 'IDLE' | 'CONNECTING' | 'LIVE' | 'RECONNECTING' | 'STOPPED' | 'FAILED';

export interface IngestStats { bitrateBps: number; bytesSent: number; queuedBytes: number; droppedVideoFrames: number; sentVideoFrames: number; reconnects: number; encoderFps: number; encoderSpeed: number }

export interface IngestParams {
  serverUrl: string; streamKey: string; accessCode: string | null;
  width: number; height: number; fps: number; videoBitrate: number; audioBitrate: number; audioChannels: number; hasAudio: boolean;
}

export interface IngestListener {
  onState(state: StreamState, message: string | null): void;
  onStats(stats: IngestStats): void;
}

const MAX_WS_BACKLOG = 16 * 1024 * 1024;

export class IngestClient {
  private ws: WebSocket | null = null;
  private rec: MediaRecorder | null = null;
  private stopped = false;
  private accepted = false;
  private backoff = 1000;
  private clientReconnects = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private lastMessageAt = 0;
  state: StreamState = 'IDLE';
  lastStats: IngestStats | null = null;
  /** Bytes produced by the recorder but not yet sent to the gateway (phone uplink congestion). */
  get uplinkBacklog(): number { return this.ws?.bufferedAmount ?? 0; }
  /** Chunks dropped locally because the uplink was too slow (never silently: counted in stats). */
  droppedChunks = 0;
  rttMs = -1;

  constructor(private readonly base: string, private readonly stream: MediaStream, private readonly mimeType: string, private params: IngestParams, private readonly listener: IngestListener) {}

  get videoBitrate(): number { return this.params.videoBitrate; }

  start() {
    this.stopped = false;
    this.setState('CONNECTING', null);
    this.connect();
  }

  private setState(s: StreamState, msg: string | null) {
    this.state = s;
    this.listener.onState(s, msg);
  }

  private connect() {
    if (this.stopped) return;
    let ws: WebSocket;
    try { ws = new WebSocket(gatewayWs(this.base, '/ws/ingest')); } catch (e) { this.retry(`Streaming gateway not reachable (${(e as Error).message})`); return; }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.connectTimer = setTimeout(() => { if (this.ws === ws) ws.close(4000, 'Streaming gateway handshake timed out'); }, 8000);
    this.accepted = false;
    ws.onopen = () => {
      if (this.ws !== ws || this.stopped) { ws.close(); return; }
      this.lastMessageAt = Date.now();
      const p = this.params;
      ws.send(JSON.stringify({ type: 'start', serverUrl: p.serverUrl, streamKey: p.streamKey, accessCode: p.accessCode ?? undefined, mimeType: this.mimeType,
        width: p.width, height: p.height, fps: p.fps, videoBitrate: p.videoBitrate, audioBitrate: p.audioBitrate, audioChannels: p.audioChannels, hasAudio: p.hasAudio }));
      this.pingTimer = setInterval(() => {
        if (Date.now() - this.lastMessageAt > 15000) { ws.close(4000, 'Streaming gateway stopped responding'); return; }
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', at: Date.now() }));
      }, 5000);
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws || this.stopped) return;
      this.lastMessageAt = Date.now();
      if (typeof e.data !== 'string') return;
      let m: { type?: string; state?: StreamState; message?: string | null; stats?: IngestStats; reason?: string; at?: number };
      try { m = JSON.parse(e.data); } catch { return; }
      switch (m.type) {
        case 'accepted':
          if (this.connectTimer) clearTimeout(this.connectTimer); this.connectTimer = null;
          this.accepted = true;
          this.backoff = 1000;
          this.startRecorder();
          break;
        case 'status':
          if (m.stats) { this.lastStats = { ...m.stats, reconnects: m.stats.reconnects + this.clientReconnects }; this.listener.onStats(this.lastStats); }
          if (m.state && m.state !== 'STOPPED' && m.state !== 'IDLE') this.setState(m.state, m.message ?? null);
          break;
        case 'restart-recorder':
          this.restartRecorder();
          break;
        case 'pong':
          if (typeof m.at === 'number') this.rttMs = Date.now() - m.at;
          break;
        case 'error':
          // Configuration problems (wrong key format, access code, not allowed) are final.
          this.stopped = true;
          this.cleanupSocket();
          this.setState('FAILED', m.message ?? 'Streaming failed');
          break;
      }
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.cleanupSocket();
      if (this.stopped) return;
      this.retry(e.reason || (this.accepted ? 'Connection to the streaming gateway was lost' : 'Streaming gateway not reachable'));
    };
    ws.onerror = () => undefined;
  }

  private retry(message: string) {
    this.stopRecorder();
    if (this.stopped) return;
    this.clientReconnects++;
    this.setState('RECONNECTING', message);
    this.reconnectTimer = setTimeout(() => this.connect(), this.backoff);
    this.backoff = Math.min(this.backoff * 2, 10_000);
  }

  private cleanupSocket() {
    if (this.connectTimer) clearTimeout(this.connectTimer); this.connectTimer = null;
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    this.stopRecorder();
    this.ws = null;
  }

  private startRecorder() {
    this.stopRecorder();
    const rec = new MediaRecorder(this.stream, { mimeType: this.mimeType, videoBitsPerSecond: Math.round(this.params.videoBitrate * 1.25), audioBitsPerSecond: this.params.audioBitrate });
    rec.ondataavailable = (e) => {
      const ws = this.ws;
      if (!e.data.size || !ws || ws.readyState !== WebSocket.OPEN || this.rec !== rec) return;
      if (ws.bufferedAmount > MAX_WS_BACKLOG) {
        // Uplink cannot keep up: restart the container so the gateway gets a clean stream at a lower rate.
        this.droppedChunks++;
        this.setBitrate(Math.max(400_000, Math.round(this.params.videoBitrate * 0.7)));
        return;
      }
      ws.send(e.data);
    };
    rec.onerror = () => this.restartRecorder();
    rec.start(250);
    this.rec = rec;
  }

  private stopRecorder() {
    const r = this.rec;
    this.rec = null;
    if (r && r.state !== 'inactive') { try { r.stop(); } catch { /* ignore */ } }
  }

  /** New container segment (fresh header); the gateway restarts its encoder for it. */
  private restartRecorder(videoBitrate?: number) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.accepted) return;
    this.stopRecorder();
    this.ws.send(JSON.stringify({ type: 'segment', videoBitrate }));
    this.startRecorder();
  }

  /** Adaptive bitrate: MediaRecorder cannot change bitrate live, so a new segment is started. */
  setBitrate(bps: number) {
    if (Math.abs(bps - this.params.videoBitrate) < 50_000) return;
    this.params = { ...this.params, videoBitrate: bps };
    this.restartRecorder(bps);
  }

  stop() {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.stopRecorder();
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN) { try { ws.send(JSON.stringify({ type: 'stop' })); } catch { /* ignore */ } setTimeout(() => { try { ws.close(1000); } catch { /* ignore */ } }, 1500); }
    this.cleanupSocket();
    this.setState('STOPPED', null);
  }
}
