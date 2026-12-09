// Incremental FLV demuxer for ffmpeg's `-f flv pipe:1` output. Emits one tag at a time.
export interface FlvTag {
  type: number; // 8 audio, 9 video, 18 script
  timestamp: number;
  data: Buffer;
  /** Video: frame type 1. */
  keyframe: boolean;
  /** AVC / AAC sequence header (decoder configuration). */
  config: boolean;
}

export class FlvParser {
  private buf: Buffer = Buffer.alloc(0);
  private headerDone = false;
  constructor(private readonly onTag: (t: FlvTag) => void) {}

  push(chunk: Buffer) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    let off = 0;
    if (!this.headerDone) {
      if (this.buf.length < 9) return;
      if (this.buf.toString('latin1', 0, 3) !== 'FLV') throw new Error('Not an FLV stream');
      const headerSize = this.buf.readUInt32BE(5);
      if (this.buf.length < headerSize + 4) return;
      off = headerSize + 4; // + PreviousTagSize0
      this.headerDone = true;
    }
    while (this.buf.length - off >= 11) {
      const type = this.buf[off] & 0x1f;
      const size = this.buf.readUIntBE(off + 1, 3);
      if (this.buf.length - off < 11 + size + 4) break;
      const ts = (this.buf.readUIntBE(off + 4, 3) | (this.buf[off + 7] << 24)) >>> 0;
      const data = Buffer.from(this.buf.subarray(off + 11, off + 11 + size));
      off += 11 + size + 4;
      let keyframe = false, config = false;
      if (type === 9 && data.length >= 2) {
        keyframe = data[0] >> 4 === 1;
        config = (data[0] & 0x0f) === 7 && data[1] === 0;
      } else if (type === 8 && data.length >= 2) {
        config = data[0] >> 4 === 10 && data[1] === 0;
      }
      this.onTag({ type, timestamp: ts, data, keyframe, config });
    }
    this.buf = off > 0 ? Buffer.from(this.buf.subarray(off)) : this.buf;
  }
}
