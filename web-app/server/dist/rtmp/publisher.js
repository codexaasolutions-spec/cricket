// Port of rtmp/RtmpPublisher.kt for FLV tags produced by ffmpeg.
// - LIVE is reported only after the server answered NetStream.Publish.Start.
// - When the network is slower than the encoder, video is dropped back to the next keyframe (audio kept).
// - Retryable failures trigger automatic reconnection with back-off; timestamps stay monotonic and
//   playback resumes from a keyframe with the cached metadata and sequence headers.
import { amfEncode } from './amf0.js';
import { MessageType } from './chunks.js';
import { RtmpConnection, RtmpError } from './connection.js';
export class RtmpPublisher {
    url;
    opts;
    state = 'IDLE';
    conn = null;
    running = false;
    metadata = null;
    videoConfig = null;
    audioConfig = null;
    waitingForKeyframe = true;
    lastVideoTs = -1;
    lastAudioTs = -1;
    bytesBefore = 0;
    dropped = 0;
    sentVideo = 0;
    reconnects = 0;
    lastError = null;
    rateWindow = [];
    maxQueueBytes;
    maxReconnectAttempts;
    constructor(url, opts = {}) {
        this.url = url;
        this.opts = opts;
        this.maxQueueBytes = opts.maxQueueBytes ?? 3 * 1024 * 1024;
        this.maxReconnectAttempts = opts.maxReconnectAttempts ?? 20;
    }
    get stats() {
        return {
            state: this.state, bytesSent: this.bytesSent(), bitrateBps: this.measuredBitrate(),
            queuedBytes: this.conn?.bufferedBytes ?? 0, droppedVideoFrames: this.dropped, sentVideoFrames: this.sentVideo,
            reconnects: this.reconnects, lastError: this.lastError,
        };
    }
    start() {
        if (this.running)
            return;
        this.running = true;
        void this.connectLoop(false);
    }
    stop() {
        this.running = false;
        this.conn?.close();
        this.conn = null;
        if (this.state !== 'FAILED')
            this.setState('STOPPED', null);
    }
    setState(s, msg) {
        this.state = s;
        if (msg != null)
            this.lastError = msg;
        this.opts.onState?.(s, msg);
    }
    bytesSent() { return this.bytesBefore + (this.conn?.bytesWritten ?? 0); }
    measuredBitrate() {
        const now = Date.now();
        this.rateWindow.push([now, this.bytesSent()]);
        while (this.rateWindow.length > 0 && now - this.rateWindow[0][0] > 2000)
            this.rateWindow.shift();
        if (this.rateWindow.length < 2)
            return 0;
        const [t0, b0] = this.rateWindow[0];
        const [t1, b1] = this.rateWindow[this.rateWindow.length - 1];
        return Math.round(((b1 - b0) * 8000) / Math.max(1, t1 - t0));
    }
    async connectLoop(reconnect) {
        let attempt = 0;
        this.setState(reconnect ? 'RECONNECTING' : 'CONNECTING', reconnect ? this.lastError : null);
        while (this.running) {
            try {
                const c = new RtmpConnection(this.url, {
                    ...this.opts.connection,
                    onServerError: (e) => this.onConnectionLost(c, e),
                });
                await c.open();
                if (!this.running) {
                    c.close();
                    return;
                }
                if (this.metadata)
                    c.writeMedia(MessageType.DATA_AMF0, 0, this.metadata);
                if (this.videoConfig)
                    c.writeMedia(MessageType.VIDEO, 0, this.videoConfig);
                if (this.audioConfig)
                    c.writeMedia(MessageType.AUDIO, 0, this.audioConfig);
                this.conn = c;
                this.waitingForKeyframe = true; // decoding must start from a keyframe
                this.setState('LIVE', null);
                return;
            }
            catch (e) {
                const err = e instanceof RtmpError ? e : new RtmpError(String(e?.message ?? e), true);
                this.lastError = err.userMessage;
                if (!err.retryable || attempt >= this.maxReconnectAttempts || !this.running) {
                    this.running = false;
                    this.setState('FAILED', err.userMessage);
                    return;
                }
                attempt++;
                this.reconnects++;
                this.setState('RECONNECTING', err.userMessage);
                await new Promise((r) => setTimeout(r, Math.min(10_000, 500 * 2 ** Math.min(attempt, 5))));
            }
        }
    }
    onConnectionLost(c, e) {
        if (this.conn !== c)
            return;
        this.lastError = e.userMessage;
        this.bytesBefore += c.bytesWritten;
        c.close();
        this.conn = null;
        if (!this.running)
            return;
        if (!e.retryable) {
            this.running = false;
            this.setState('FAILED', e.userMessage);
            return;
        }
        this.reconnects++;
        void this.connectLoop(true);
    }
    /** Highest timestamp written so far (to keep timestamps monotonic across encoder restarts). */
    get lastTimestamp() { return Math.max(this.lastVideoTs, this.lastAudioTs, 0); }
    /** Next video must be a keyframe (e.g. a new encoder segment starts). */
    requireKeyframe() { this.waitingForKeyframe = true; }
    /** Feeds one FLV tag from the encoder. Never blocks. */
    push(tag) {
        if (tag.type === 18) {
            this.metadata = Buffer.concat([amfEncode('@setDataFrame'), tag.data]);
            if (this.conn)
                this.safeWrite(this.conn, MessageType.DATA_AMF0, 0, this.metadata);
            return;
        }
        if (tag.config) {
            if (tag.type === 9)
                this.videoConfig = tag.data;
            else
                this.audioConfig = tag.data;
            if (this.conn)
                this.safeWrite(this.conn, tag.type, 0, tag.data);
            return;
        }
        const c = this.conn;
        if (!c) {
            if (tag.type === 9)
                this.dropped++;
            return;
        }
        if (tag.type === 9) {
            if (this.waitingForKeyframe && !tag.keyframe) {
                this.dropped++;
                return;
            }
            if (c.bufferedBytes + tag.data.length > this.maxQueueBytes && !tag.keyframe) {
                // Network can't keep up: skip video until the next keyframe.
                this.dropped++;
                this.waitingForKeyframe = true;
                return;
            }
            this.waitingForKeyframe = false;
            const ts = Math.max(tag.timestamp, this.lastVideoTs);
            this.lastVideoTs = ts;
            if (this.safeWrite(c, MessageType.VIDEO, ts, tag.data))
                this.sentVideo++;
        }
        else if (tag.type === 8) {
            if (c.bufferedBytes > this.maxQueueBytes * 2)
                return; // extreme congestion
            const ts = Math.max(tag.timestamp, this.lastAudioTs);
            this.lastAudioTs = ts;
            this.safeWrite(c, MessageType.AUDIO, ts, tag.data);
        }
    }
    safeWrite(c, type, ts, body) {
        try {
            c.writeMedia(type, ts, body);
            return true;
        }
        catch (e) {
            this.onConnectionLost(c, e instanceof RtmpError ? e : new RtmpError('Connection to the streaming server was lost.', true));
            return false;
        }
    }
}
//# sourceMappingURL=publisher.js.map