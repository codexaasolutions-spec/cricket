// Port of rtmp/Amf0.kt — AMF0 encoding/decoding, enough for RTMP command and metadata messages.
export class EcmaArray {
    entries;
    constructor(entries) {
        this.entries = entries;
    }
}
export function amfEncode(...values) {
    const parts = [];
    for (const v of values)
        write(parts, v);
    return Buffer.concat(parts);
}
function u16(n) { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; }
function u32(n) { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; }
function writeKey(parts, k) { const b = Buffer.from(k, 'utf8'); parts.push(u16(b.length), b); }
function write(parts, v) {
    if (v === null || v === undefined) {
        parts.push(Buffer.from([0x05]));
        return;
    }
    if (typeof v === 'number') {
        const b = Buffer.alloc(9);
        b[0] = 0x00;
        b.writeDoubleBE(v, 1);
        parts.push(b);
        return;
    }
    if (typeof v === 'boolean') {
        parts.push(Buffer.from([0x01, v ? 1 : 0]));
        return;
    }
    if (typeof v === 'string') {
        const b = Buffer.from(v, 'utf8');
        if (b.length > 0xffff)
            parts.push(Buffer.from([0x0c]), u32(b.length));
        else
            parts.push(Buffer.from([0x02]), u16(b.length));
        parts.push(b);
        return;
    }
    if (v instanceof EcmaArray) {
        const entries = Object.entries(v.entries);
        parts.push(Buffer.from([0x08]), u32(entries.length));
        for (const [k, val] of entries) {
            writeKey(parts, k);
            write(parts, val);
        }
        parts.push(u16(0), Buffer.from([0x09]));
        return;
    }
    if (typeof v === 'object' && !Array.isArray(v)) {
        parts.push(Buffer.from([0x03]));
        for (const [k, val] of Object.entries(v)) {
            writeKey(parts, k);
            write(parts, val);
        }
        parts.push(u16(0), Buffer.from([0x09]));
        return;
    }
    throw new Error(`Unsupported AMF0 type ${typeof v}`);
}
/** Decodes all values. Objects become plain records. */
export function amfDecodeAll(d) {
    let pos = 0;
    const need = (n) => { if (pos + n > d.length)
        throw new Error('Truncated AMF0'); };
    const u8 = () => { need(1); return d[pos++]; };
    const r16 = () => { need(2); const v = d.readUInt16BE(pos); pos += 2; return v; };
    const r32 = () => { need(4); const v = d.readUInt32BE(pos); pos += 4; return v; };
    const str = (len) => { need(len); const s = d.toString('utf8', pos, pos + len); pos += len; return s; };
    const props = () => {
        const m = {};
        for (;;) {
            const k = str(r16());
            if (k === '' && pos < d.length && d[pos] === 0x09) {
                pos++;
                return m;
            }
            m[k] = value();
        }
    };
    const value = () => {
        const t = u8();
        switch (t) {
            case 0x00: {
                need(8);
                const v = d.readDoubleBE(pos);
                pos += 8;
                return v;
            }
            case 0x01: return u8() !== 0;
            case 0x02: return str(r16());
            case 0x0c: return str(r32());
            case 0x03: return props();
            case 0x08:
                r32();
                return props();
            case 0x0a: {
                const n = r32();
                const a = [];
                for (let i = 0; i < n; i++)
                    a.push(value());
                return a;
            }
            case 0x05:
            case 0x06: return null;
            case 0x0b:
                need(10);
                pos += 10;
                return null;
            default: throw new Error(`Unsupported AMF0 marker ${t}`);
        }
    };
    const list = [];
    while (pos < d.length)
        list.push(value());
    return list;
}
//# sourceMappingURL=amf0.js.map