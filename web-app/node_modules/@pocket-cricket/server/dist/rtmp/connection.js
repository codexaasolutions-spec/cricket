// Port of rtmp/RtmpConnection.kt + RtmpProbe. One RTMP(S) publishing connection: TCP/TLS connect,
// handshake, connect / releaseStream / FCPublish / createStream / publish, then wait for
// NetStream.Publish.Start. After open() resolves media can be written; a background reader answers
// pings/acks and reports server-side errors through onServerError.
// probeRtmp() ("Test connection") opens and immediately closes without sending media.
import net from 'node:net';
import tls from 'node:tls';
import { randomBytes } from 'node:crypto';
import { EcmaArray, amfDecodeAll, amfEncode } from './amf0.js';
import { ByteSource, ChunkReader, ChunkWriter, MessageType } from './chunks.js';
export class RtmpError extends Error {
    userMessage;
    retryable;
    constructor(userMessage, retryable) {
        super(userMessage);
        this.userMessage = userMessage;
        this.retryable = retryable;
    }
}
export async function probeRtmp(url, opts = {}) {
    const t0 = Date.now();
    const c = new RtmpConnection(url, opts);
    try {
        await c.open();
    }
    finally {
        c.close();
    }
    return Date.now() - t0;
}
export class RtmpConnection {
    url;
    opts;
    socket = null;
    src = new ByteSource();
    writer;
    reader;
    transactionId = 1;
    streamId = 0;
    serverWindow = 2_500_000;
    lastAckSent = 0;
    closed = false;
    opened = false;
    timeoutMs;
    get bytesWritten() { return this.writer?.bytesWritten ?? 0; }
    /** Bytes accepted by the socket but not yet sent (network congestion indicator). */
    get bufferedBytes() { return this.socket?.writableLength ?? 0; }
    get isClosed() { return this.closed; }
    constructor(url, opts) {
        this.url = url;
        this.opts = opts;
        this.timeoutMs = opts.timeoutMs ?? 10_000;
    }
    async open() {
        const timer = setTimeout(() => this.src.fail(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })), this.timeoutMs);
        try {
            this.socket = await this.connect();
            this.socket.on('data', (b) => this.src.push(b));
            this.socket.on('end', () => this.src.fail(Object.assign(new Error('EOF'), { code: 'EOF' })));
            this.socket.on('error', (e) => this.src.fail(e));
            this.socket.on('close', () => this.src.fail(Object.assign(new Error('EOF'), { code: 'EOF' })));
            await this.handshake();
            this.writer = new ChunkWriter((b) => this.socket.write(b));
            this.reader = new ChunkReader(this.src);
            this.writer.setChunkSize(4096);
            await this.connectAndPublish();
            this.opened = true;
            void this.readLoop();
        }
        catch (e) {
            this.close();
            throw mapError(e);
        }
        finally {
            clearTimeout(timer);
        }
    }
    connect() {
        return new Promise((resolve, reject) => {
            const to = setTimeout(() => { s.destroy(); reject(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })); }, this.timeoutMs);
            const done = (sock) => { clearTimeout(to); sock.removeAllListeners('error'); resolve(sock); };
            const fail = (e) => { clearTimeout(to); reject(e); };
            let s;
            if (this.url.secure) {
                s = tls.connect({ host: this.url.host, port: this.url.port, servername: net.isIP(this.url.host) ? undefined : this.url.host,
                    rejectUnauthorized: this.opts.rejectUnauthorized ?? true, ca: this.opts.ca }, () => done(s));
            }
            else {
                s = net.connect({ host: this.url.host, port: this.url.port }, () => done(s));
            }
            s.setNoDelay(true);
            s.once('error', fail);
        });
    }
    async handshake() {
        const c1 = randomBytes(1536);
        c1.writeUInt32BE(Date.now() >>> 0, 0);
        c1.fill(0, 4, 8);
        this.socket.write(Buffer.concat([Buffer.from([3]), c1]));
        const s0 = (await this.src.read(1))[0];
        if (s0 !== 3)
            throw new RtmpError(`This server does not speak RTMP (got version ${s0}). Check the server URL.`, false);
        const s1 = await this.src.read(1536);
        await this.src.read(1536);
        this.socket.write(s1); // C2 echoes S1
    }
    sendCommand(name, args, csid = 3, msgStream = 0) {
        const tid = this.transactionId++;
        this.writer.write({ csid, timestamp: 0, typeId: MessageType.COMMAND_AMF0, streamId: msgStream, payload: amfEncode(name, tid, ...args) });
        return tid;
    }
    async connectAndPublish() {
        const u = this.url;
        const connectTid = this.sendCommand('connect', [{ app: u.app, type: 'nonprivate', flashVer: 'FMLE/3.0 (compatible; PocketCricket)', swfUrl: u.tcUrl, tcUrl: u.tcUrl }]);
        await this.awaitResult(connectTid, 'connect');
        this.sendCommand('releaseStream', [null, u.streamKey]);
        this.sendCommand('FCPublish', [null, u.streamKey]);
        const csTid = this.sendCommand('createStream', [null]);
        const res = await this.awaitResult(csTid, 'createStream');
        this.streamId = typeof res[3] === 'number' ? Math.trunc(res[3]) : 1;
        this.sendCommand('publish', [null, u.streamKey, 'live'], 4, this.streamId);
        await this.awaitPublishStart();
    }
    async awaitResult(tid, what) {
        for (;;) {
            const m = await this.reader.readMessage();
            if (this.handleControl(m))
                continue;
            if (m.typeId !== MessageType.COMMAND_AMF0)
                continue;
            const v = amfDecodeAll(m.payload);
            const name = v[0];
            const id = typeof v[1] === 'number' ? Math.trunc(v[1]) : null;
            if (id === tid && name === '_result')
                return v;
            if (id === tid && name === '_error') {
                const info = (v[3] ?? {});
                throw new RtmpError(`Server rejected ${what}: ${info.description ?? info.code ?? 'unknown error'}`, false);
            }
            if (name === 'onStatus')
                checkStatus(v);
        }
    }
    async awaitPublishStart() {
        for (;;) {
            const m = await this.reader.readMessage();
            if (this.handleControl(m))
                continue;
            if (m.typeId !== MessageType.COMMAND_AMF0)
                continue;
            const v = amfDecodeAll(m.payload);
            if (v[0] === 'onStatus' && checkStatus(v))
                return;
        }
    }
    handleControl(m) {
        switch (m.typeId) {
            case MessageType.SET_CHUNK_SIZE:
            case MessageType.ABORT:
            case MessageType.ACK: return true;
            case MessageType.SET_PEER_BANDWIDTH: {
                const size = m.payload.length >= 4 ? m.payload.readUInt32BE(0) : 2_500_000;
                const p = Buffer.alloc(4);
                p.writeUInt32BE(size >>> 0);
                this.writer.write({ csid: 2, timestamp: 0, typeId: MessageType.WINDOW_ACK_SIZE, streamId: 0, payload: p });
                return true;
            }
            case MessageType.WINDOW_ACK_SIZE:
                if (m.payload.length >= 4)
                    this.serverWindow = m.payload.readUInt32BE(0);
                return true;
            case MessageType.USER_CONTROL:
                if (m.payload.length >= 6 && m.payload.readUInt16BE(0) === 6) {
                    const resp = Buffer.concat([Buffer.from([0, 7]), m.payload.subarray(2, 6)]);
                    this.writer.write({ csid: 2, timestamp: 0, typeId: MessageType.USER_CONTROL, streamId: 0, payload: resp });
                }
                return true;
        }
        const read = this.reader.bytesRead;
        if (read - this.lastAckSent >= this.serverWindow / 2) {
            this.lastAckSent = read;
            const p = Buffer.alloc(4);
            p.writeUInt32BE(read >>> 0);
            this.writer.write({ csid: 2, timestamp: 0, typeId: MessageType.ACK, streamId: 0, payload: p });
        }
        return false;
    }
    async readLoop() {
        try {
            while (!this.closed) {
                const m = await this.reader.readMessage();
                if (this.handleControl(m))
                    continue;
                if (m.typeId === MessageType.COMMAND_AMF0) {
                    const v = amfDecodeAll(m.payload);
                    if (v[0] === 'onStatus')
                        checkStatus(v);
                }
            }
        }
        catch (e) {
            if (!this.closed)
                this.opts.onServerError?.(e instanceof RtmpError ? e : new RtmpError('Connection to the streaming server was lost.', true));
        }
    }
    writeMetadata(meta) {
        this.writeMessage({ csid: 4, timestamp: 0, typeId: MessageType.DATA_AMF0, streamId: this.streamId, payload: amfEncode('@setDataFrame', 'onMetaData', new EcmaArray(meta)) });
    }
    /** Writes one FLV tag body as an RTMP audio/video/data message. */
    writeMedia(typeId, timestampMs, body) {
        const csid = typeId === MessageType.AUDIO ? 5 : typeId === MessageType.VIDEO ? 6 : 4;
        this.writeMessage({ csid, timestamp: timestampMs, typeId, streamId: this.streamId, payload: body });
    }
    writeMessage(m) {
        if (this.closed || !this.opened || this.socket?.destroyed)
            throw new RtmpError('Connection to the streaming server was lost.', true);
        this.writer.write(m);
    }
    close() {
        if (this.closed)
            return;
        this.closed = true;
        try {
            if (this.writer && this.streamId !== 0) {
                const tid = this.transactionId++;
                this.writer.write({ csid: 3, timestamp: 0, typeId: MessageType.COMMAND_AMF0, streamId: 0, payload: amfEncode('FCUnpublish', tid, null, this.url.streamKey) });
                this.writer.write({ csid: 3, timestamp: 0, typeId: MessageType.COMMAND_AMF0, streamId: 0, payload: amfEncode('deleteStream', tid + 1, null, this.streamId) });
            }
        }
        catch { /* ignore */ }
        try {
            this.socket?.end();
            this.socket?.destroy();
        }
        catch { /* ignore */ }
    }
}
/** Returns true for NetStream.Publish.Start; throws for errors. */
function checkStatus(v) {
    const info = v[3];
    if (!info || typeof info !== 'object')
        return false;
    const code = info.code != null ? String(info.code) : null;
    if (code == null)
        return false;
    const level = info.level != null ? String(info.level) : null;
    if (code === 'NetStream.Publish.Start')
        return true;
    if (level === 'error' || code.includes('Failed') || code.includes('BadName') || code.includes('Rejected')) {
        throw new RtmpError(code.includes('BadName') ? 'The stream key is already in use or invalid.' : `The server refused the stream (${code}). Check that the stream key is current.`, false);
    }
    return false;
}
function mapError(e) {
    if (e instanceof RtmpError)
        return e;
    const err = e;
    const code = err?.code ?? '';
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN')
        return new RtmpError('Server address not found. Check the server URL and your internet connection.', true);
    if (code === 'ECONNREFUSED')
        return new RtmpError('Could not reach the streaming server (connection refused).', true);
    if (code === 'ETIMEDOUT')
        return new RtmpError('The streaming server did not respond in time. Your connection may be slow.', true);
    if (code === 'EOF' || code === 'ECONNRESET' || code === 'EPIPE')
        return new RtmpError('The server closed the connection. The stream key may be wrong or expired.', false);
    if (code.startsWith('ERR_TLS') || code.startsWith('ERR_SSL') || /certificate|SSL|TLS/i.test(err?.message ?? '') || code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'SELF_SIGNED_CERT_IN_CHAIN' || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE')
        return new RtmpError(`Secure (RTMPS) connection failed: ${err.message}`, true);
    return new RtmpError(`Network error: ${err?.message ?? String(e)}`, true);
}
//# sourceMappingURL=connection.js.map