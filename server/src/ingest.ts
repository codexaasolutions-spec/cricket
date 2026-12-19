// /ws/ingest — receives the composited broadcast (camera + graphics) from the browser as MediaRecorder
// chunks, transcodes it with ffmpeg to H.264/AAC FLV and publishes it with RtmpPublisher.
// The stream key arrives once in the "start" message, is kept only in memory, is never logged and is
// never placed on a command line (ffmpeg writes to a pipe; Node speaks RTMP itself).
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { WebSocket, RawData } from 'ws';
import { hostAllowed, type Config } from './config.js';
import { forgetSecret, log, redact, registerSecret } from './log.js';
import { codeMatches } from './net.js';
import { FlvParser, type FlvTag } from './rtmp/flv.js';
import { RtmpPublisher, type StreamState } from './rtmp/publisher.js';
import { RtmpUrl } from './rtmp/url.js';

export interface StartMessage {
  type: 'start';
  serverUrl: string;
  streamKey: string;
  accessCode?: string;
  mimeType: string;
  width: number; height: number; fps: number;
  videoBitrate: number; audioBitrate: number; audioChannels: number;
  hasAudio: boolean;
}

/** Longest wait for a replaced encoder to hand over its last pictures. */
const DRAIN_MS = 1500;
const MAX_STDIN_BACKLOG = 32 * 1024 * 1024;
export const activeIngests = new Set<IngestSession>();

const clampInt = (v: unknown, lo: number, hi: number, def: number) => {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : def;
  return Math.max(lo, Math.min(hi, n));
};
const even = (n: number) => n - (n % 2);

export class IngestSession {
  private publisher: RtmpPublisher | null = null;
  private ffmpeg: ChildProcessWithoutNullStreams | null = null;
  private gen = 0;
  private draining: { gen: number; ff: ChildProcessWithoutNullStreams } | null = null;
  /** Settles once the newest encoder's output is on air. */
  private onAir: Promise<unknown> = Promise.resolve();
  private started = false;
  private stopping = false;
  private awaitingSegment = false;
  private params!: StartMessage;
  private url: RtmpUrl | null = null;
  private encoderStats = { fps: 0, speed: 0, drop: 0, frames: 0 };
  private encoderDeaths: number[] = [];
  private lastStderr: string[] = [];
  private ticker: ReturnType<typeof setInterval> | null = null;
  private lastState: StreamState = 'IDLE';

  constructor(private readonly ws: WebSocket, private readonly cfg: Config, private readonly ip: string) {
    ws.on('message', (data: RawData, isBinary: boolean) => this.onMessage(data, isBinary));
    ws.on('close', () => this.shutdown('client closed'));
    ws.on('error', () => this.shutdown('socket error'));
  }

  private send(o: Record<string, unknown>) {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(o));
  }

  private fail(message: string) {
    this.send({ type: 'error', message });
    this.shutdown(message);
    try { this.ws.close(1008, message.slice(0, 120)); } catch { /* ignore */ }
  }

  private onMessage(data: RawData, isBinary: boolean) {
    if (isBinary) {
      const ff = this.ffmpeg;
      if (!this.started || this.awaitingSegment || !ff) return; // chunks of a dead segment are discarded
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      if (ff.stdin.writableLength > MAX_STDIN_BACKLOG) { this.fail('The gateway cannot keep up with the video. Lower the quality preset.'); return; }
      ff.stdin.write(buf, () => undefined);
      return;
    }
    let m: Record<string, unknown>;
    try { m = JSON.parse(data.toString()); } catch { this.fail('Malformed message'); return; }
    switch (m.type) {
      case 'start': this.start(m as unknown as StartMessage); break;
      case 'segment': this.newSegment(m); break;
      case 'stop': this.shutdown('stopped by user'); this.send({ type: 'status', state: 'STOPPED', message: null }); try { this.ws.close(1000); } catch { /* ignore */ } break;
      case 'ping': this.send({ type: 'pong', at: m.at }); break;
      default: break;
    }
  }

  private start(m: StartMessage) {
    if (this.started) return;
    if (!codeMatches(this.cfg, m.accessCode)) { this.fail('Gateway access code is wrong. Check Stream settings → Gateway.'); return; }
    if (activeIngests.size >= this.cfg.maxStreams) { this.fail('The gateway is already running the maximum number of streams.'); return; }
    if (!this.cfg.ffmpegPath) { this.fail('ffmpeg is not installed on the gateway.'); return; }
    let url: RtmpUrl;
    try { url = RtmpUrl.parse(String(m.serverUrl ?? ''), String(m.streamKey ?? '')); } catch (e) { this.fail((e as Error).message); return; }
    if (!hostAllowed(this.cfg, url.host)) { this.fail(`This gateway does not allow streaming to ${url.host}.`); return; }
    const mime = String(m.mimeType ?? '');
    if (!/^video\/(webm|mp4|x-matroska)/i.test(mime)) { this.fail('Unsupported recorder format'); return; }
    this.params = {
      ...m,
      mimeType: mime,
      width: even(clampInt(m.width, 320, 1920, 1280)),
      height: even(clampInt(m.height, 240, 1920, 720)),
      fps: clampInt(m.fps, 15, 30, 30),
      videoBitrate: clampInt(m.videoBitrate, 300_000, 8_000_000, 2_000_000),
      audioBitrate: clampInt(m.audioBitrate, 64_000, 192_000, 128_000),
      audioChannels: clampInt(m.audioChannels, 1, 2, 1),
      hasAudio: m.hasAudio !== false,
    };
    registerSecret(url.streamKey);
    if (this.cfg.accessCode) registerSecret(this.cfg.accessCode);
    this.url = url;
    this.started = true;
    activeIngests.add(this);
    log.info('ingest start', { ip: this.ip, dest: url.toString(), w: this.params.width, h: this.params.height, fps: this.params.fps, br: this.params.videoBitrate });
    this.publisher = new RtmpPublisher(url, { onState: (s, msg) => this.onPublisherState(s, msg) });
    this.publisher.start();
    this.spawnEncoder();
    this.send({ type: 'accepted' });
    this.ticker = setInterval(() => this.sendStatus(), 1000);
  }

  /** The browser restarted its recorder (fresh container header), optionally at a new bitrate. */
  private newSegment(m: Record<string, unknown>) {
    if (!this.started || this.stopping) return;
    if (typeof m.videoBitrate === 'number') this.params.videoBitrate = clampInt(m.videoBitrate, 300_000, 8_000_000, this.params.videoBitrate);
    log.info('encoder segment restart', { videoBitrate: this.params.videoBitrate });
    this.spawnEncoder(this.drainEncoder());
    this.awaitingSegment = false;
  }

  private onPublisherState(s: StreamState, msg: string | null) {
    this.lastState = s;
    this.sendStatus(msg);
    if (s === 'FAILED') this.fail(msg ?? 'Streaming failed');
  }

  private sendStatus(message: string | null = null) {
    const st = this.publisher?.stats;
    if (!st) return;
    this.send({
      type: 'status', state: st.state, message: message ?? (st.state === 'RECONNECTING' || st.state === 'FAILED' ? st.lastError : null),
      stats: {
        bitrateBps: st.bitrateBps, bytesSent: st.bytesSent, queuedBytes: st.queuedBytes, droppedVideoFrames: st.droppedVideoFrames + this.encoderStats.drop,
        sentVideoFrames: st.sentVideoFrames, reconnects: st.reconnects, encoderFps: this.encoderStats.fps, encoderSpeed: this.encoderStats.speed,
      },
    });
  }

  private ffmpegArgs(): string[] {
    const p = this.params;
    const gop = p.fps * 2;
    const vb = p.videoBitrate;
    const args = ['-hide_banner', '-loglevel', 'warning', '-stats', '-stats_period', '1',
      '-fflags', '+genpts', '-analyzeduration', '3000000', '-probesize', '3000000', '-thread_queue_size', '1024', '-i', 'pipe:0'];
    if (!p.hasAudio) args.push('-f', 'lavfi', '-i', `anullsrc=r=44100:cl=${p.audioChannels === 2 ? 'stereo' : 'mono'}`);
    args.push('-map', '0:v:0', '-map', p.hasAudio ? '0:a:0' : '1:a:0');
    const enc = this.cfg.videoEncoder;
    args.push('-c:v', enc);
    // A short lookahead (0.7 s, invisible behind Facebook's own delay) instead of zerolatency: without it every keyframe
    // re-sharpens the picture and a tripod shot visibly pulses every two seconds.
    if (enc === 'libx264') args.push('-preset', this.cfg.x264Preset, '-bf', '0', '-rc-lookahead', '20', '-x264-params', 'sliced-threads=1:sync-lookahead=0', '-profile:v', 'main');
    args.push('-pix_fmt', 'yuv420p',
      '-vf', `setpts=PTS-STARTPTS,scale=${p.width}:${p.height}:force_original_aspect_ratio=decrease,pad=${p.width}:${p.height}:(ow-iw)/2:(oh-ih)/2,setsar=1`,
      '-r', String(p.fps), '-fps_mode', 'cfr', '-g', String(gop), '-keyint_min', String(gop), '-sc_threshold', '0',
      '-b:v', String(vb), '-maxrate', String(vb), '-bufsize', String(vb * 2),
      '-c:a', 'aac', '-af', 'aresample=async=1:first_pts=0', '-b:a', String(p.audioBitrate), '-ar', '44100', '-ac', String(p.audioChannels),
      '-avoid_negative_ts', 'make_zero', '-max_interleave_delta', '1000000',
      '-f', 'flv', '-flvflags', 'no_duration_filesize', 'pipe:1');
    if (!p.hasAudio) args.splice(args.indexOf('-f', args.indexOf('-ac')), 0, '-shortest');
    return args;
  }

  /** Lets the previous encoder finish the pictures it still holds, so a new segment does not cut a hole in the stream. */
  private drainEncoder(): Promise<unknown> | null {
    const old = this.ffmpeg;
    if (!old) return null;
    this.ffmpeg = null;
    this.draining = { gen: this.gen, ff: old };
    const closed = new Promise<void>((resolve) => {
      const t = setTimeout(() => { try { old.kill('SIGKILL'); } catch { /* ignore */ } resolve(); }, DRAIN_MS);
      old.once('close', () => { clearTimeout(t); resolve(); });
    });
    old.stdin.end();
    return Promise.all([closed, this.onAir]);
  }

  private spawnEncoder(previous: Promise<unknown> | null = null) {
    const gen = ++this.gen;
    const pub = this.publisher!;
    const current = () => gen === this.gen || gen === this.draining?.gen;
    let offset = 0;
    let held: FlvTag[] | null = [];
    const emit = (tag: FlvTag) => {
      tag.timestamp = tag.config || tag.type === 18 ? 0 : tag.timestamp + offset;
      pub.push(tag);
    };
    const goOnAir = () => {
      if (!current() || !held) return;
      if (this.draining && this.draining.gen < gen) this.draining = null;
      offset = gen === 1 ? 0 : pub.lastTimestamp + Math.round(1000 / this.params.fps);
      pub.requireKeyframe();
      const tags = held; held = null;
      for (const tag of tags) emit(tag);
    };
    if (previous) this.onAir = previous.then(goOnAir); else goOnAir();
    const ff = spawn(this.cfg.ffmpegPath!, this.ffmpegArgs(), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.ffmpeg = ff;
    const parser = new FlvParser((tag) => {
      if (!current()) return;
      if (held) held.push(tag); else emit(tag);
    });
    ff.stdout.on('data', (b: Buffer) => {
      if (!current()) return;
      try { parser.push(b); } catch (e) { log.warn('flv parse error', { err: String(e) }); }
    });
    ff.stdin.on('error', () => undefined);
    let errBuf = '';
    ff.stderr.on('data', (b: Buffer) => {
      errBuf += b.toString();
      const parts = errBuf.split(/[\r\n]+/);
      errBuf = parts.pop() ?? '';
      for (const line of parts) this.onEncoderLine(line);
    });
    ff.on('error', (e) => { if (gen === this.gen) this.fail(`Could not start ffmpeg: ${e.message}`); });
    ff.on('exit', (code, signal) => {
      if (gen !== this.gen || this.stopping) return;
      this.ffmpeg = null;
      const now = Date.now();
      this.encoderDeaths = this.encoderDeaths.filter((t) => now - t < 60_000);
      this.encoderDeaths.push(now);
      const detail = this.lastStderr.slice(-10).join(' | ');
      log.warn('encoder exited', { code, signal, detail });
      if (this.encoderDeaths.length > 5) { this.fail(`The video encoder keeps failing: ${friendlyEncoderError(detail)}`); return; }
      // The next input must start with a fresh container header.
      this.awaitingSegment = true;
      this.send({ type: 'restart-recorder', reason: friendlyEncoderError(detail) });
    });
  }

  private onEncoderLine(line: string) {
    const l = line.trim();
    if (!l) return;
    if (l.startsWith('frame=')) {
      const num = (re: RegExp) => { const m = re.exec(l); return m ? Number(m[1]) : 0; };
      this.encoderStats = { frames: num(/frame=\s*(\d+)/), fps: num(/fps=\s*([\d.]+)/), speed: num(/speed=\s*([\d.]+)x/), drop: num(/drop=\s*(\d+)/) };
      return;
    }
    this.lastStderr.push(redact(l).slice(0, 300));
    if (this.lastStderr.length > 20) this.lastStderr.shift();
  }

  private killEncoder() {
    const ff = this.ffmpeg;
    this.ffmpeg = null;
    this.gen++;
    const old = this.draining; this.draining = null;
    if (old) { try { old.ff.kill('SIGKILL'); } catch { /* ignore */ } }
    if (ff) { try { ff.stdin.destroy(); } catch { /* ignore */ } try { ff.kill('SIGKILL'); } catch { /* ignore */ } }
  }

  shutdown(reason: string) {
    if (this.stopping) return;
    this.stopping = true;
    if (this.ticker) clearInterval(this.ticker);
    this.killEncoder();
    this.publisher?.stop();
    activeIngests.delete(this);
    if (this.url) forgetSecret(this.url.streamKey);
    this.url = null;
    if (this.started) log.info('ingest stop', { ip: this.ip, reason, lastState: this.lastState });
  }
}

function friendlyEncoderError(detail: string): string {
  if (/Invalid data found|EBML|matroska|moov atom/i.test(detail)) return 'The browser video stream was interrupted; restarting the encoder.';
  if (/Unknown encoder|Encoder not found/i.test(detail)) return 'The configured video encoder is not available on the gateway.';
  return detail ? redact(detail) : 'Encoder stopped unexpectedly';
}
