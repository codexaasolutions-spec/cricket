// Port of sync/SyncClient.kt. Runs on the scoring (controller) phone. Commands are sent one at a time
// (stop-and-wait) for strict ordering. After a disconnect the unacknowledged command is resent with the
// same id; the camera phone answers DUPLICATE instead of applying it twice.
import { equalsConstantTime, hmac, hmacB64, nonce } from './crypto';
import { FrameConnection, MAX_FRAME, Msg, numOrNull, str, strOrNull, type Ack, type Command, type Pipe } from './protocol';
import type { PairingInfo } from './pairing';
import { SnapshotReceiver } from './snapshots';

export type ConnectionState = 'CONNECTING' | 'CONNECTED' | 'DISCONNECTED' | 'AUTH_FAILED' | 'STOPPED';

export interface SyncControllerListener {
  onState?(state: ConnectionState, detail: string | null): void;
  onAck?(ack: Ack): void;
  onSnapshot?(version: number, data: string): void;
  onLatency?(millis: number): void;
  onPending?(count: number): void;
  onDiagnostics?(data: SyncDiagnostics): void;
}

export interface OutboxStorage { load(): Promise<Command[]>; save(commands: Command[]): Promise<void> }
export interface SyncDiagnostics {
  epoch: string | null; version: number; lastSnapshotAt: number; lastMessageAt: number;
  pending: number; reconnects: number; acknowledgements: number; duplicates: number; rejected: number;
  ackLatencyMs: number; stale: boolean; storageError: string | null;
}

export class SyncController {
  private running = false;
  private outbox: Command[] = [];
  private conn: FrameConnection | null = null;
  private inFlight: Command | null = null;
  private inFlightSentAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastPing = 0;
  private wake: (() => void) | null = null;
  private ready = false;
  private generation = 0;
  private storageChain: Promise<void> = Promise.resolve();
  private storageWrites = 0;
  private snapshots = new SnapshotReceiver();
  private emittedDiagnostics = '';
  private diagnostics: SyncDiagnostics = { epoch: null, version: -1, lastSnapshotAt: 0, lastMessageAt: 0,
    pending: 0, reconnects: 0, acknowledgements: 0, duplicates: 0, rejected: 0, ackLatencyMs: -1, stale: false, storageError: null };
  state: ConnectionState = 'DISCONNECTED';

  constructor(
    private readonly info: PairingInfo,
    private readonly deviceId: string,
    private readonly deviceName: string,
    private readonly connect: () => Promise<Pipe>,
    private readonly listener: SyncControllerListener = {},
    private readonly ackTimeoutMs = 6_000,
    private readonly storage?: OutboxStorage,
  ) {}

  get pendingCount(): number { return this.outbox.length + (this.inFlight ? 1 : 0); }

  start() {
    if (this.running) return;
    this.running = true;
    const generation = ++this.generation;
    void (async () => {
      try {
        const saved = await this.storage?.load() ?? [];
        if (!this.running || this.generation !== generation) return;
        if (saved.length > 512 || saved.some((c) => !c || typeof c.id !== 'string' || typeof c.kind !== 'string' || !c.payload)) throw new Error('Pending scoring journal is invalid; recover it before reconnecting');
        const ids = new Set(saved.map((c) => c.id));
        this.outbox = [...saved, ...this.outbox.filter((c) => !ids.has(c.id))];
        this.ready = true; this.notify();
        await this.persist();
        if (this.running && this.generation === generation) await this.connectLoop(generation);
      } catch (error) {
        this.running = false;
        this.diagnostics.storageError = (error as Error).message;
        this.setState('DISCONNECTED', this.diagnostics.storageError); this.notify();
      }
    })();
  }

  stop() {
    this.running = false;
    this.generation++;
    const c = this.conn;
    if (c) c.sendFinalAndClose(Msg.bye('controller stopped'), 'controller stopped');
    this.setState('STOPPED', null);
    this.wake?.();
  }

  send(command: Command) {
    if (this.pendingCount >= 512) throw new Error('512 updates are pending. Reconnect before scoring more; no pending updates were removed.');
    const size = this.commandBytes(command);
    if (size > MAX_FRAME) throw new Error('This scoring update exceeds the relay frame limit; shorten it before sending.');
    const queued = [...(this.inFlight ? [this.inFlight] : []), ...this.outbox].reduce((n, item) => n + this.commandBytes(item), 0);
    if (queued + size > 8 * MAX_FRAME) throw new Error('The pending scoring journal is full. Reconnect before scoring more; pending updates were retained.');
    this.outbox.push(command);
    this.notify();
    if (this.ready) void this.persist().then(() => this.pump()).catch(() => this.conn?.close('Could not save pending scoring updates'));
  }
  private commandBytes(command: Command): number {
    return new TextEncoder().encode(JSON.stringify({ seq: Number.MAX_SAFE_INTEGER, mac: 'x'.repeat(44), body: JSON.stringify(Msg.command(command)) })).length;
  }

  private notify() {
    this.diagnostics = { ...this.diagnostics, pending: this.pendingCount,
      stale: this.state !== 'CONNECTED' || !this.diagnostics.lastMessageAt || Date.now() - this.diagnostics.lastMessageAt > 6000 };
    this.listener.onPending?.(this.pendingCount);
    const encoded = JSON.stringify(this.diagnostics);
    if (encoded !== this.emittedDiagnostics) { this.emittedDiagnostics = encoded; this.listener.onDiagnostics?.({ ...this.diagnostics }); }
  }

  private persist(): Promise<void> {
    if (!this.storage) return Promise.resolve();
    const commands = [...(this.inFlight ? [this.inFlight] : []), ...this.outbox];
    this.storageWrites++;
    const write = this.storageChain.catch(() => undefined).then(() => this.storage!.save(commands));
    this.storageChain = write;
    return write.then(() => { this.diagnostics.storageError = null; }, (error) => {
      this.diagnostics.storageError = `Pending updates could not be saved: ${(error as Error).message}`;
      this.notify(); throw error;
    }).finally(() => { this.storageWrites--; });
  }

  private setState(s: ConnectionState, detail: string | null) {
    this.state = s;
    this.listener.onState?.(s, detail);
    this.notify();
  }

  private sleep(ms: number) {
    return new Promise<void>((r) => { const t = setTimeout(() => { this.wake = null; r(); }, ms); this.wake = () => { clearTimeout(t); this.wake = null; r(); }; });
  }

  private async connectLoop(generation: number) {
    let backoff = 500;
    while (this.running && generation === this.generation) {
      this.setState('CONNECTING', this.info.room);
      let c: FrameConnection | null = null;
      try {
        c = new FrameConnection(await this.connect());
        if (!this.running || generation !== this.generation) { c.close('Controller stopped'); break; }
        const authError = await this.handshake(c);
        if (!this.running || generation !== this.generation) { c.close('Controller stopped'); break; }
        if (authError != null) {
          c.close();
          this.setState('AUTH_FAILED', authError);
          this.running = false;
          return;
        }
        this.conn = c;
        this.diagnostics.lastMessageAt = Date.now();
        backoff = 500;
        this.setState('CONNECTED', null);
        if (this.inFlight) { this.outbox.unshift(this.inFlight); this.inFlight = null; }
        this.timer = setInterval(() => this.pump(), 500);
        this.pump();
        await this.readerLoop(c);
      } catch (e) {
        if (!this.running) break;
        this.setState('DISCONNECTED', (e as Error).message || 'Disconnected');
      } finally {
        if (this.timer) { clearInterval(this.timer); this.timer = null; }
        c?.close();
        this.conn = null;
      }
      if (!this.running) break;
      this.diagnostics.reconnects++; this.notify();
      await this.sleep(backoff);
      backoff = Math.min(backoff * 2, 5_000);
    }
  }

  /** Returns null on success or a human-readable reason. */
  private async handshake(c: FrameConnection): Promise<string | null> {
    const nonceC = nonce();
    c.sendRaw({ t: 'hello', v: 1, features: ['snapshot_delta_v1', 'snapshot_chunks_v1'], deviceId: this.deviceId, deviceName: this.deviceName, nonce: nonceC, key: this.info.keyKind === 'CODE' ? 'code' : 'qr' });
    const ch = await c.receiveRaw();
    if (strOrNull(ch, 't') === 'error') return strOrNull(ch, 'reason') ?? 'Rejected';
    if (strOrNull(ch, 't') !== 'challenge') return 'Unexpected reply';
    const nonceS = str(ch, 'nonce');
    c.sendRaw({ t: 'auth', proof: await hmacB64(this.info.secret, `auth|${nonceC}|${nonceS}|${this.deviceId}`) });
    const w = await c.receiveRaw();
    if (strOrNull(w, 't') === 'error') return strOrNull(w, 'reason') ?? 'Rejected';
    if (strOrNull(w, 't') !== 'welcome') return 'Unexpected reply';
    // Mutual authentication: make sure we are talking to the phone that showed the code.
    const expected = await hmacB64(this.info.secret, `srv|${nonceS}|${nonceC}`);
    if (!equalsConstantTime(expected, strOrNull(w, 'proof') ?? '')) return 'Camera phone failed verification';
    c.sessionKey = await hmac(this.info.secret, `session|${nonceC}|${nonceS}`);
    const epoch = strOrNull(w, 'epoch');
    // A new transport always bootstraps from a full snapshot; a host restart may reset its counter.
    this.snapshots.reset();
    this.diagnostics.epoch = epoch;
    return null;
  }

  private pump() {
    const c = this.conn;
    if (!c || !this.running || c.closed) return;
    const now = Date.now();
    this.notify();
    if (this.inFlight && now - this.inFlightSentAt > this.ackTimeoutMs) {
      // No ack in time: treat the link as dead; reconnect will resend.
      c.close('Ack timeout');
      return;
    }
    if (!this.inFlight && this.outbox.length > 0 && this.storageWrites === 0 && !this.diagnostics.storageError) {
      const next = this.outbox.shift()!;
      this.inFlight = next;
      this.inFlightSentAt = now;
      c.send(Msg.command(next)).catch(() => c.close());
    }
    if (now - this.lastPing > 3_000) {
      this.lastPing = now;
      c.send(Msg.ping(now)).catch(() => c.close());
    }
  }

  private async readerLoop(c: FrameConnection) {
    while (this.running) {
      const m = await c.receive(10_000);
      if (!this.running || this.conn !== c) return;
      this.diagnostics.lastMessageAt = Date.now();
      switch (strOrNull(m, 't')) {
        case 'ack': {
          const a = Msg.parseAck(m);
          if (this.inFlight?.id !== a.commandId) break;
          this.diagnostics.ackLatencyMs = Date.now() - this.inFlightSentAt;
          this.diagnostics.acknowledgements++;
          if (a.status === 'DUPLICATE') this.diagnostics.duplicates++;
          if (a.status === 'REJECTED') this.diagnostics.rejected++;
          this.inFlight = null;
          await this.persist();
          this.listener.onAck?.(a);
          this.notify();
          this.pump();
          break;
        }
        case 'snapshot': case 'snapshot_delta': case 'snapshot_chunk': {
          const epoch = strOrNull(m, 'epoch');
          if (epoch != null && epoch !== this.diagnostics.epoch) throw new Error('Snapshot belongs to another host session');
          let data: string | null;
          try { data = this.snapshots.accept(m); } catch {
            this.snapshots.reset(); await c.send({ t: 'snapshot_request' }); break;
          }
          if (data != null) {
            this.listener.onSnapshot?.(this.snapshots.version, data);
            this.diagnostics.version = this.snapshots.version; this.diagnostics.lastSnapshotAt = Date.now(); this.notify();
          }
          break;
        }
        case 'pong': this.listener.onLatency?.(Date.now() - (numOrNull(m, 'at') ?? 0)); break;
        case 'bye': throw new Error(strOrNull(m, 'reason') ?? 'Disconnected by camera phone');
        default: break;
      }
    }
  }
}
