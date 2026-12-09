// /ws/ingest — receives the composited broadcast (camera + graphics) from the browser as MediaRecorder
// chunks, transcodes it with ffmpeg to H.264/AAC FLV and publishes it with RtmpPublisher.
// The stream key arrives once in the "start" message, is kept only in memory, is never logged and is
// never placed on a command line (ffmpeg writes to a pipe; Node speaks RTMP itself).
import { spawn } from 'node:child_process';
import { hostAllowed } from './config.js';
import { forgetSecret, log, redact, registerSecret } from './log.js';
import { codeMatches } from './net.js';
import { FlvParser } from './rtmp/flv.js';
import { RtmpPublisher } from './rtmp/publisher.js';
import { RtmpUrl } from './rtmp/url.js';
const MAX_STDIN_BACKLOG = 32 * 1024 * 1024;
export const activeIngests = new Set();
const clampInt = (v, lo, hi, def) => {
    const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : def;
    return Math.max(lo, Math.min(hi, n));
};
const even = (n) => n - (n % 2);
export class IngestSession {
    ws;
    cfg;
    ip;
    publisher = null;
    ffmpeg = null;
    gen = 0;
    started = false;
    stopping = false;
    awaitingSegment = false;
    params;
    url = null;
    encoderStats = { fps: 0, speed: 0, drop: 0, frames: 0 };
    encoderDeaths = [];
    lastStderr = [];
    ticker = null;
    lastState = 'IDLE';
    constructor(ws, cfg, ip) {
        this.ws = ws;
        this.cfg = cfg;
        this.ip = ip;
        ws.on('message', (data, isBinary) => this.onMessage(data, isBinary));
        ws.on('close', () => this.shutdown('client closed'));
        ws.on('error', () => this.shutdown('socket error'));
    }
    send(o) {
        if (this.ws.readyState === this.ws.OPEN)
            this.ws.send(JSON.stringify(o));
    }
    fail(message) {
        this.send({ type: 'error', message });
        this.shutdown(message);
        try {
            this.ws.close(1008, message.slice(0, 120));
        }
        catch { /* ignore */ }
    }
    onMessage(data, isBinary) {
        if (isBinary) {
            const ff = this.ffmpeg;
            if (!this.started || this.awaitingSegment || !ff)
                return; // chunks of a dead segment are discarded
            const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
            if (ff.stdin.writableLength > MAX_STDIN_BACKLOG) {
                this.fail('The gateway cannot keep up with the video. Lower the quality preset.');
                return;
            }
            ff.stdin.write(buf, () => undefined);
            return;
        }
        let m;
        try {
            m = JSON.parse(data.toString());
        }
        catch {
            this.fail('Malformed message');
            return;
        }
        switch (m.type) {
            case 'start':
                this.start(m);
                break;
            case 'segment':
                this.newSegment(m);
                break;
            case 'stop':
                this.shutdown('stopped by user');
                this.send({ type: 'status', state: 'STOPPED', message: null });
                try {
                    this.ws.close(1000);
                }
                catch { /* ignore */ }
                break;
            case 'ping':
                this.send({ type: 'pong', at: m.at });
                break;
            default: break;
        }
    }
    start(m) {
        if (this.started)
            return;
        if (!codeMatches(this.cfg, m.accessCode)) {
            this.fail('Gateway access code is wrong. Check Stream settings → Gateway.');
            return;
        }
        if (activeIngests.size >= this.cfg.maxStreams) {
            this.fail('The gateway is already running the maximum number of streams.');
            return;
        }
        if (!this.cfg.ffmpegPath) {
            this.fail('ffmpeg is not installed on the gateway.');
            return;
        }
        let url;
        try {
            url = RtmpUrl.parse(String(m.serverUrl ?? ''), String(m.streamKey ?? ''));
        }
        catch (e) {
            this.fail(e.message);
            return;
        }
        if (!hostAllowed(this.cfg, url.host)) {
            this.fail(`This gateway does not allow streaming to ${url.host}.`);
            return;
        }
        const mime = String(m.mimeType ?? '');
        if (!/^video\/(webm|mp4|x-matroska)/i.test(mime)) {
            this.fail('Unsupported recorder format');
            return;
        }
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
        if (this.cfg.accessCode)
            registerSecret(this.cfg.accessCode);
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
    newSegment(m) {
        if (!this.started || this.stopping)
            return;
        if (typeof m.videoBitrate === 'number')
            this.params.videoBitrate = clampInt(m.videoBitrate, 300_000, 8_000_000, this.params.videoBitrate);
        this.killEncoder();
        this.spawnEncoder();
        this.awaitingSegment = false;
    }
    onPublisherState(s, msg) {
        this.lastState = s;
        this.sendStatus(msg);
        if (s === 'FAILED')
            this.fail(msg ?? 'Streaming failed');
    }
    sendStatus(message = null) {
        const st = this.publisher?.stats;
        if (!st)
            return;
        this.send({
            type: 'status', state: st.state, message: message ?? (st.state === 'RECONNECTING' || st.state === 'FAILED' ? st.lastError : null),
            stats: {
                bitrateBps: st.bitrateBps, bytesSent: st.bytesSent, queuedBytes: st.queuedBytes, droppedVideoFrames: st.droppedVideoFrames + this.encoderStats.drop,
                sentVideoFrames: st.sentVideoFrames, reconnects: st.reconnects, encoderFps: this.encoderStats.fps, encoderSpeed: this.encoderStats.speed,
            },
        });
    }
    ffmpegArgs() {
        const p = this.params;
        const gop = p.fps * 2;
        const vb = p.videoBitrate;
        const args = ['-hide_banner', '-loglevel', 'error', '-stats', '-stats_period', '1',
            '-fflags', '+genpts', '-analyzeduration', '3000000', '-probesize', '3000000', '-thread_queue_size', '1024', '-i', 'pipe:0'];
        if (!p.hasAudio)
            args.push('-f', 'lavfi', '-i', `anullsrc=r=44100:cl=${p.audioChannels === 2 ? 'stereo' : 'mono'}`);
        args.push('-map', '0:v:0', '-map', p.hasAudio ? '0:a:0' : '1:a:0');
        const enc = this.cfg.videoEncoder;
        args.push('-c:v', enc);
        if (enc === 'libx264')
            args.push('-preset', this.cfg.x264Preset, '-tune', 'zerolatency', '-profile:v', 'main');
        args.push('-pix_fmt', 'yuv420p', '-vf', `scale=${p.width}:${p.height}:force_original_aspect_ratio=decrease,pad=${p.width}:${p.height}:(ow-iw)/2:(oh-ih)/2,setsar=1`, '-r', String(p.fps), '-fps_mode', 'cfr', '-g', String(gop), '-keyint_min', String(gop), '-sc_threshold', '0', '-b:v', String(vb), '-maxrate', String(vb), '-bufsize', String(vb * 2), '-c:a', 'aac', '-b:a', String(p.audioBitrate), '-ar', '44100', '-ac', String(p.audioChannels), '-f', 'flv', '-flvflags', 'no_duration_filesize', 'pipe:1');
        if (!p.hasAudio)
            args.splice(args.indexOf('-f', args.indexOf('-ac')), 0, '-shortest');
        return args;
    }
    spawnEncoder() {
        const gen = ++this.gen;
        const pub = this.publisher;
        const offset = gen === 1 ? 0 : pub.lastTimestamp + Math.round(1000 / this.params.fps);
        pub.requireKeyframe();
        const ff = spawn(this.cfg.ffmpegPath, this.ffmpegArgs(), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        this.ffmpeg = ff;
        const parser = new FlvParser((tag) => {
            if (gen !== this.gen)
                return;
            tag.timestamp = tag.config || tag.type === 18 ? 0 : tag.timestamp + offset;
            pub.push(tag);
        });
        ff.stdout.on('data', (b) => {
            if (gen !== this.gen)
                return;
            try {
                parser.push(b);
            }
            catch (e) {
                log.warn('flv parse error', { err: String(e) });
            }
        });
        ff.stdin.on('error', () => undefined);
        let errBuf = '';
        ff.stderr.on('data', (b) => {
            errBuf += b.toString();
            const parts = errBuf.split(/[\r\n]+/);
            errBuf = parts.pop() ?? '';
            for (const line of parts)
                this.onEncoderLine(line);
        });
        ff.on('error', (e) => { if (gen === this.gen)
            this.fail(`Could not start ffmpeg: ${e.message}`); });
        ff.on('exit', (code, signal) => {
            if (gen !== this.gen || this.stopping)
                return;
            this.ffmpeg = null;
            const now = Date.now();
            this.encoderDeaths = this.encoderDeaths.filter((t) => now - t < 60_000);
            this.encoderDeaths.push(now);
            const detail = this.lastStderr.slice(-3).join(' | ');
            log.warn('encoder exited', { code, signal, detail });
            if (this.encoderDeaths.length > 5) {
                this.fail(`The video encoder keeps failing: ${friendlyEncoderError(detail)}`);
                return;
            }
            // The next input must start with a fresh container header.
            this.awaitingSegment = true;
            this.send({ type: 'restart-recorder', reason: friendlyEncoderError(detail) });
        });
    }
    onEncoderLine(line) {
        const l = line.trim();
        if (!l)
            return;
        if (l.startsWith('frame=')) {
            const num = (re) => { const m = re.exec(l); return m ? Number(m[1]) : 0; };
            this.encoderStats = { frames: num(/frame=\s*(\d+)/), fps: num(/fps=\s*([\d.]+)/), speed: num(/speed=\s*([\d.]+)x/), drop: num(/drop=\s*(\d+)/) };
            return;
        }
        this.lastStderr.push(redact(l).slice(0, 300));
        if (this.lastStderr.length > 20)
            this.lastStderr.shift();
    }
    killEncoder() {
        const ff = this.ffmpeg;
        this.ffmpeg = null;
        this.gen++;
        if (ff) {
            try {
                ff.stdin.destroy();
            }
            catch { /* ignore */ }
            try {
                ff.kill('SIGKILL');
            }
            catch { /* ignore */ }
        }
    }
    shutdown(reason) {
        if (this.stopping)
            return;
        this.stopping = true;
        if (this.ticker)
            clearInterval(this.ticker);
        this.killEncoder();
        this.publisher?.stop();
        activeIngests.delete(this);
        if (this.url)
            forgetSecret(this.url.streamKey);
        this.url = null;
        if (this.started)
            log.info('ingest stop', { ip: this.ip, reason, lastState: this.lastState });
    }
}
function friendlyEncoderError(detail) {
    if (/Invalid data found|EBML|matroska|moov atom/i.test(detail))
        return 'The browser video stream was interrupted; restarting the encoder.';
    if (/Unknown encoder|Encoder not found/i.test(detail))
        return 'The configured video encoder is not available on the gateway.';
    return detail ? redact(detail) : 'Encoder stopped unexpectedly';
}
//# sourceMappingURL=ingest.js.map