// Port of sync/Protocol.kt. Frames travel over a message pipe (WebSocket relay or in-memory) instead
// of a raw TCP socket, but the security layer is identical: after the handshake every frame carries a
// sequence number and an HMAC-SHA256 under the session key, so frames cannot be forged, altered or
// replayed — not even by the relay server, which never learns the pairing secret.
import { equalsConstantTime, hmacB64 } from './crypto';

export type Json = Record<string, unknown>;

/** A command sent from the scoring phone to the camera phone. */
export interface Command { id: string; kind: string; payload: Json }
export const CommandKind = { EVENT: 'event', UNDO: 'undo', REPLACE: 'replace', GRAPHICS: 'graphics' } as const;

export type AckStatus = 'APPLIED' | 'DUPLICATE' | 'REJECTED';
export interface Ack { commandId: string; status: AckStatus; reason: string | null }
export const ack = (commandId: string, status: AckStatus, reason: string | null = null): Ack => ({ commandId, status, reason });

export class ProtocolError extends Error {}
/** Transient storage failure: retain the command and retry instead of acknowledging rejection. */
export class RetryableCommandError extends Error {}

/** Bidirectional text-message channel. */
export interface Pipe {
  send(text: string): void;
  close(reason?: string): void;
  onMessage: ((text: string) => void) | null;
  onClose: ((reason: string) => void) | null;
}

export const MAX_FRAME = 1024 * 1024;
const MAX_QUEUED_BYTES = 8 * MAX_FRAME;

export class FrameConnection {
  sessionKey: Uint8Array | null = null;
  private sendSeq = 0;
  private recvSeq = 0;
  private queue: string[] = [];
  private waiters: { resolve: (s: string) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> | null }[] = [];
  private closedReason: string | null = null;
  private sendChain: Promise<void> = Promise.resolve();
  private queuedBytes = 0;
  private sendingBytes = 0;

  constructor(private readonly pipe: Pipe) {
    pipe.onMessage = (text) => {
      const bytes = new TextEncoder().encode(text).length;
      if (bytes > MAX_FRAME || this.queuedBytes + bytes > MAX_QUEUED_BYTES) { this.close('Receive queue exceeded; reconnect to resync'); return; }
      const w = this.waiters.shift();
      if (w) { if (w.timer) clearTimeout(w.timer); w.resolve(text); } else { this.queue.push(text); this.queuedBytes += bytes; }
    };
    pipe.onClose = (reason) => this.markClosed(reason || 'Connection closed');
  }

  get closed() { return this.closedReason != null; }

  private markClosed(reason: string) {
    if (this.closedReason != null) return;
    this.closedReason = reason;
    for (const w of this.waiters.splice(0)) { if (w.timer) clearTimeout(w.timer); w.reject(new ProtocolError(reason)); }
  }

  private readFrame(timeoutMs: number): Promise<string> {
    const q = this.queue.shift();
    if (q !== undefined) { this.queuedBytes -= new TextEncoder().encode(q).length; return Promise.resolve(q); }
    if (this.closedReason != null) return Promise.reject(new ProtocolError(this.closedReason));
    return new Promise((resolve, reject) => {
      const w = { resolve, reject, timer: null as ReturnType<typeof setTimeout> | null };
      if (timeoutMs > 0) w.timer = setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(new ProtocolError('Timed out'));
        this.close('Timed out');
      }, timeoutMs);
      this.waiters.push(w);
    });
  }

  private writeFrame(text: string) {
    if (this.closedReason != null) throw new ProtocolError(this.closedReason);
    if (new TextEncoder().encode(text).length > MAX_FRAME) throw new ProtocolError('Frame too large');
    this.pipe.send(text);
  }

  sendRaw(o: Json) { this.writeFrame(JSON.stringify(o)); }

  async receiveRaw(timeoutMs = 10_000): Promise<Json> {
    return parseObj(await this.readFrame(timeoutMs));
  }

  private closing = false;

  /** Signed send. Sends are serialized so sequence numbers go out in order. */
  send(o: Json): Promise<void> {
    const key = this.sessionKey;
    if (!key) return Promise.reject(new ProtocolError('Not authenticated'));
    if (this.closing || this.closedReason != null) return Promise.reject(new ProtocolError('Connection closing'));
    return this.signedSend(key, o);
  }

  /** Sends one last signed frame (e.g. bye), refuses any later send, then closes. */
  sendFinalAndClose(o: Json, reason: string) {
    if (this.closing || this.closedReason != null) return;
    const key = this.sessionKey;
    this.closing = true;
    const p = key ? this.signedSend(key, o) : Promise.resolve();
    p.catch(() => undefined).finally(() => this.close(reason));
  }

  private signedSend(key: Uint8Array, o: Json): Promise<void> {
    const seq = ++this.sendSeq;
    const body = JSON.stringify(o);
    const bytes = new TextEncoder().encode(body).length;
    if (this.sendingBytes + bytes > MAX_QUEUED_BYTES) { this.close('Send queue exceeded; reconnect to resync'); return Promise.reject(new ProtocolError('Send queue exceeded')); }
    this.sendingBytes += bytes;
    const p = this.sendChain.then(async () => {
      const mac = await hmacB64(key, `${seq}|${body}`);
      this.writeFrame(JSON.stringify({ seq, mac, body }));
    });
    this.sendChain = p.catch(() => undefined);
    void p.finally(() => { this.sendingBytes -= bytes; }).catch(() => undefined);
    return p;
  }

  async receive(timeoutMs = 15_000): Promise<Json> {
    const key = this.sessionKey;
    if (!key) throw new ProtocolError('Not authenticated');
    const env = parseObj(await this.readFrame(timeoutMs));
    const seq = env.seq, body = env.body, mac = env.mac;
    if (!Number.isSafeInteger(seq) || (seq as number) < 1 || typeof body !== 'string' || typeof mac !== 'string') throw new ProtocolError('Bad frame');
    const expected = await hmacB64(key, `${seq}|${body}`);
    if (!equalsConstantTime(expected, mac)) throw new ProtocolError('Bad frame signature');
    if ((seq as number) !== this.recvSeq + 1) throw new ProtocolError('Replayed or out-of-order frame');
    this.recvSeq = seq as number;
    return parseObj(body);
  }

  close(reason = 'Closed') {
    if (this.closedReason == null) { try { this.pipe.close(reason); } catch { /* ignore */ } }
    this.markClosed(reason);
  }
}

function parseObj(text: string): Json {
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new ProtocolError('Malformed frame'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ProtocolError('Malformed frame');
  return v as Json;
}

export const str = (o: Json, k: string): string => {
  const v = o[k];
  if (typeof v !== 'string') throw new ProtocolError(`Missing ${k}`);
  return v;
};
export const strOrNull = (o: Json, k: string): string | null => (typeof o[k] === 'string' ? (o[k] as string) : null);
export const numOrNull = (o: Json, k: string): number | null => (typeof o[k] === 'number' && Number.isFinite(o[k]) ? (o[k] as number) : null);

export const Msg = {
  command: (c: Command): Json => ({ t: 'cmd', id: c.id, kind: c.kind, payload: c.payload }),
  ack: (a: Ack): Json => ({ t: 'ack', id: a.commandId, status: a.status, reason: a.reason }),
  snapshot: (version: number, data: string): Json => ({ t: 'snapshot', version, data }),
  ping: (now: number): Json => ({ t: 'ping', at: now }),
  pong: (at: number): Json => ({ t: 'pong', at }),
  bye: (reason: string): Json => ({ t: 'bye', reason }),
  parseCommand(o: Json): Command {
    const p = o.payload;
    return { id: str(o, 'id').slice(0, 128), kind: str(o, 'kind'), payload: p && typeof p === 'object' && !Array.isArray(p) ? (p as Json) : {} };
  },
  parseAck(o: Json): Ack {
    const s = str(o, 'status');
    if (s !== 'APPLIED' && s !== 'DUPLICATE' && s !== 'REJECTED') throw new ProtocolError('Bad ack');
    return { commandId: str(o, 'id'), status: s, reason: strOrNull(o, 'reason') };
  },
};

/**
 * Pipe whose incoming messages/close are buffered until handlers are attached, like a socket's
 * receive buffer (a frame may arrive before the reader is set up).
 */
export class BufferedPipe implements Pipe {
  private pending: string[] = [];
  private pendingBytes = 0;
  private pendingClose: string | null = null;
  private _onMessage: ((text: string) => void) | null = null;
  private _onClose: ((reason: string) => void) | null = null;
  constructor(public send: (text: string) => void, public close: (reason?: string) => void) {}
  get onMessage() { return this._onMessage; }
  set onMessage(f) { this._onMessage = f; if (f) { this.pendingBytes = 0; for (const m of this.pending.splice(0)) f(m); } if (f && this.pendingClose != null && this._onClose) this.flushClose(); }
  get onClose() { return this._onClose; }
  set onClose(f) { this._onClose = f; if (f && this.pendingClose != null && this.pending.length === 0) this.flushClose(); }
  private flushClose() { const r = this.pendingClose!; this.pendingClose = null; this._onClose?.(r); }
  /** Called by the transport. */
  deliver(text: string) {
    if (this._onMessage) this._onMessage(text);
    else {
      const bytes = new TextEncoder().encode(text).length;
      if (this.pendingBytes + bytes > MAX_QUEUED_BYTES) { this.pending = []; this.pendingBytes = 0; this.pendingClose = 'Receive queue exceeded'; this.close('Receive queue exceeded'); return; }
      this.pending.push(text); this.pendingBytes += bytes;
    }
  }
  deliverClose(reason: string) {
    if (this._onClose && this.pending.length === 0) this._onClose(reason); else this.pendingClose = reason;
  }
}

/** Two connected in-memory pipes (tests, same-device preview). Delivery is FIFO; close arrives after queued frames. */
export function pipePair(): [BufferedPipe, BufferedPipe] {
  let closed = false;
  const pipes: BufferedPipe[] = [];
  const mk = (self: number) => new BufferedPipe(
    (text) => { if (closed) return; /* like a socket write after the peer closed */ queueMicrotask(() => pipes[1 - self].deliver(text)); },
    (reason = 'Closed') => {
      if (closed) return;
      closed = true;
      queueMicrotask(() => { pipes[1 - self].deliverClose(reason); pipes[self].deliverClose(reason); });
    },
  );
  pipes.push(mk(0), mk(1));
  return [pipes[0], pipes[1]];
}
