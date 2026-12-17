import { ProtocolError, type Json } from './protocol';

interface MatchDocument extends Json { events: unknown[] }
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

/** Large full recovery snapshots use individually bounded, authenticated frames. */
export function snapshotFrames(frame: Json, chunked: boolean): Json[] {
  const text = JSON.stringify(frame);
  if (!chunked || new TextEncoder().encode(text).length < 512 * 1024) return [frame];
  if (new TextEncoder().encode(text).length > MAX_SNAPSHOT_BYTES) throw new ProtocolError('Snapshot exceeds 8 MiB recovery limit');
  const size = 48 * 1024, count = Math.ceil(text.length / size);
  return Array.from({ length: count }, (_, index) => ({ t: 'snapshot_chunk', epoch: frame.epoch, version: frame.version, count, index, data: text.slice(index * size, (index + 1) * size) }));
}
function document(data: string): MatchDocument {
  const value = JSON.parse(data);
  if (!value || value.format !== 'pocket-cricket-match' || !Array.isArray(value.events)) throw new ProtocolError('Invalid match snapshot');
  return value;
}

/** Per-peer prefix patches. Corrections, config changes and reconnects fall back to a full snapshot. */
export class SnapshotSender {
  private prior: MatchDocument | null = null;
  private version = -1;
  encode(version: number, data: string, epoch: string, delta: boolean): Json {
    const next = document(data), prior = this.prior;
    let frame: Json = { t: 'snapshot', version, epoch, data };
    if (delta && prior && JSON.stringify(prior.config) === JSON.stringify(next.config)) {
      let prefix = 0;
      while (prefix < prior.events.length && prefix < next.events.length && JSON.stringify(prior.events[prefix]) === JSON.stringify(next.events[prefix])) prefix++;
      const patch: Json = { t: 'snapshot_delta', epoch, version, baseVersion: this.version, prefix, events: next.events.slice(prefix) };
      if (JSON.stringify(patch).length < data.length) frame = patch;
    }
    this.prior = next; this.version = version;
    return frame;
  }
  reset() { this.prior = null; this.version = -1; }
}

export class SnapshotReceiver {
  private current: MatchDocument | null = null;
  private chunks: { version: number; count: number; parts: string[]; bytes: number } | null = null;
  version = -1;
  reset() { this.current = null; this.version = -1; this.chunks = null; }
  accept(frame: Json): string | null {
    const version = frame.version;
    if (!Number.isSafeInteger(version) || (version as number) < 0) throw new ProtocolError('Invalid snapshot version');
    if ((version as number) <= this.version) return null;
    if (frame.t === 'snapshot_chunk') {
      const count = frame.count, index = frame.index;
      if (!Number.isSafeInteger(count) || (count as number) < 1 || (count as number) > 256 || !Number.isSafeInteger(index) || typeof frame.data !== 'string') throw new ProtocolError('Invalid snapshot chunk');
      if (index === 0) this.chunks = { version: version as number, count: count as number, parts: [], bytes: 0 };
      const chunks = this.chunks;
      if (!chunks || chunks.version !== version || chunks.count !== count || chunks.parts.length !== index) throw new ProtocolError('Snapshot chunk gap');
      chunks.bytes += new TextEncoder().encode(frame.data).length;
      if (chunks.bytes > MAX_SNAPSHOT_BYTES) { this.chunks = null; throw new ProtocolError('Snapshot exceeds recovery limit'); }
      chunks.parts.push(frame.data);
      if (chunks.parts.length !== count) return null;
      this.chunks = null;
      const joined = JSON.parse(chunks.parts.join(''));
      if (joined.t !== 'snapshot' && joined.t !== 'snapshot_delta' || joined.version !== version || joined.epoch !== frame.epoch) throw new ProtocolError('Invalid recovered snapshot');
      return this.accept(joined);
    }
    let next: MatchDocument;
    if (frame.t === 'snapshot') {
      if (typeof frame.data !== 'string') throw new ProtocolError('Invalid snapshot');
      next = document(frame.data);
    } else {
      if (!this.current || frame.baseVersion !== this.version) throw new ProtocolError('Snapshot gap; full resync required');
      const prefix = frame.prefix;
      if (!Number.isSafeInteger(prefix) || (prefix as number) < 0 || (prefix as number) > this.current.events.length || !Array.isArray(frame.events)) throw new ProtocolError('Invalid snapshot delta');
      next = { ...this.current, events: [...this.current.events.slice(0, prefix as number), ...frame.events] };
    }
    this.current = next; this.version = version as number;
    return JSON.stringify(next);
  }
}
