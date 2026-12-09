export const MessageType = {
    SET_CHUNK_SIZE: 1, ABORT: 2, ACK: 3, USER_CONTROL: 4, WINDOW_ACK_SIZE: 5, SET_PEER_BANDWIDTH: 6,
    AUDIO: 8, VIDEO: 9, DATA_AMF0: 18, COMMAND_AMF0: 20,
};
/** Writes RTMP messages as chunks. Each message starts with a type-0 header. */
export class ChunkWriter {
    out;
    chunkSize = 128;
    bytesWritten = 0;
    constructor(out) {
        this.out = out;
    }
    setChunkSize(size) {
        const p = Buffer.alloc(4);
        p.writeUInt32BE(size & 0x7fffffff);
        this.write({ csid: 2, timestamp: 0, typeId: MessageType.SET_CHUNK_SIZE, streamId: 0, payload: p });
        this.chunkSize = size;
    }
    write(m) {
        const ts = m.timestamp >>> 0;
        const extended = ts >= 0xffffff;
        const h = [];
        basicHeader(h, 0, m.csid);
        const t24 = extended ? 0xffffff : ts;
        h.push((t24 >>> 16) & 0xff, (t24 >>> 8) & 0xff, t24 & 0xff);
        const len = m.payload.length;
        h.push((len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff);
        h.push(m.typeId & 0xff);
        h.push(m.streamId & 0xff, (m.streamId >>> 8) & 0xff, (m.streamId >>> 16) & 0xff, (m.streamId >>> 24) & 0xff);
        if (extended)
            h.push((ts >>> 24) & 0xff, (ts >>> 16) & 0xff, (ts >>> 8) & 0xff, ts & 0xff);
        const parts = [Buffer.from(h)];
        let offset = 0;
        while (offset < len) {
            if (offset > 0) {
                const c = [];
                basicHeader(c, 3, m.csid);
                if (extended)
                    c.push((ts >>> 24) & 0xff, (ts >>> 16) & 0xff, (ts >>> 8) & 0xff, ts & 0xff);
                parts.push(Buffer.from(c));
            }
            const n = Math.min(this.chunkSize, len - offset);
            parts.push(m.payload.subarray(offset, offset + n));
            offset += n;
        }
        const all = Buffer.concat(parts);
        this.bytesWritten += all.length;
        this.out(all);
    }
}
function basicHeader(h, fmt, csid) {
    if (csid >= 2 && csid <= 63)
        h.push((fmt << 6) | csid);
    else if (csid >= 64 && csid <= 319)
        h.push(fmt << 6, csid - 64);
    else {
        const v = csid - 64;
        h.push((fmt << 6) | 1, v & 0xff, (v >>> 8) & 0xff);
    }
}
/** Async byte source fed from a socket. */
export class ByteSource {
    chunks = [];
    length = 0;
    waiter = null;
    error = null;
    bytesRead = 0;
    push(b) { this.chunks.push(b); this.length += b.length; this.flush(); }
    fail(e) { this.error = e; this.flush(); }
    take(n) {
        const all = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
        const out = all.subarray(0, n);
        const rest = all.subarray(n);
        this.chunks = rest.length ? [rest] : [];
        this.length -= n;
        this.bytesRead += n;
        return Buffer.from(out);
    }
    flush() {
        const w = this.waiter;
        if (!w)
            return;
        if (this.length >= w.n) {
            this.waiter = null;
            w.resolve(this.take(w.n));
        }
        else if (this.error) {
            this.waiter = null;
            w.reject(this.error);
        }
    }
    read(n) {
        if (this.length >= n)
            return Promise.resolve(this.take(n));
        if (this.error)
            return Promise.reject(this.error);
        return new Promise((resolve, reject) => { this.waiter = { n, resolve, reject }; });
    }
}
/** Reassembles incoming chunks (all four header formats, extended timestamps, chunk size changes). */
export class ChunkReader {
    src;
    prev = new Map();
    chunkSize = 128;
    constructor(src) {
        this.src = src;
    }
    get bytesRead() { return this.src.bytesRead; }
    async u8() { return (await this.src.read(1))[0]; }
    async u24() { const b = await this.src.read(3); return (b[0] << 16) | (b[1] << 8) | b[2]; }
    async u32() { return (await this.src.read(4)).readUInt32BE(0); }
    async readMessage() {
        for (;;) {
            const b0 = await this.u8();
            const fmt = b0 >>> 6;
            let csid = b0 & 0x3f;
            if (csid === 0)
                csid = (await this.u8()) + 64;
            else if (csid === 1) {
                const lo = await this.u8();
                const hi = await this.u8();
                csid = lo + 64 + (hi << 8);
            }
            let p = this.prev.get(csid);
            if (!p) {
                p = { timestamp: 0, delta: 0, length: 0, typeId: 0, streamId: 0, buffer: null, filled: 0, extended: false };
                this.prev.set(csid, p);
            }
            if (fmt === 0) {
                let ts = await this.u24();
                p.length = await this.u24();
                p.typeId = await this.u8();
                const sid = await this.src.read(4);
                p.streamId = sid.readUInt32LE(0);
                p.extended = ts === 0xffffff;
                if (p.extended)
                    ts = await this.u32();
                p.timestamp = ts;
                p.delta = 0;
                p.buffer = null;
            }
            else if (fmt === 1) {
                let d = await this.u24();
                p.length = await this.u24();
                p.typeId = await this.u8();
                p.extended = d === 0xffffff;
                if (p.extended)
                    d = await this.u32();
                p.delta = d;
                p.timestamp += d;
                p.buffer = null;
            }
            else if (fmt === 2) {
                let d = await this.u24();
                p.extended = d === 0xffffff;
                if (p.extended)
                    d = await this.u32();
                p.delta = d;
                p.timestamp += d;
                p.buffer = null;
            }
            else {
                if (p.extended)
                    await this.u32();
                if (p.buffer == null)
                    p.timestamp += p.delta;
            }
            if (p.length > 16 * 1024 * 1024)
                throw new Error('Message too large');
            if (p.buffer == null) {
                p.buffer = Buffer.alloc(p.length);
                p.filled = 0;
            }
            const n = Math.min(this.chunkSize, p.length - p.filled);
            if (n > 0) {
                (await this.src.read(n)).copy(p.buffer, p.filled);
                p.filled += n;
            }
            if (p.filled >= p.length) {
                const buf = p.buffer;
                p.buffer = null;
                const msg = { csid, timestamp: p.timestamp, typeId: p.typeId, streamId: p.streamId, payload: buf };
                if (msg.typeId === MessageType.SET_CHUNK_SIZE && buf.length >= 4) {
                    this.chunkSize = Math.max(1, buf.readUInt32BE(0) & 0x7fffffff);
                }
                return msg;
            }
        }
    }
}
//# sourceMappingURL=chunks.js.map