// Port of sync/SyncClient.kt. Runs on the scoring (controller) phone. Commands are sent one at a time
// (stop-and-wait) for strict ordering. After a disconnect the unacknowledged command is resent with the
// same id; the camera phone answers DUPLICATE instead of applying it twice.
import { equalsConstantTime, hmac, hmacB64, nonce } from './crypto';
import { FrameConnection, Msg, numOrNull, str, strOrNull, type Ack, type Command, type Pipe } from './protocol';
import type { PairingInfo } from './pairing';

export type ConnectionState = 'CONNECTING' | 'CONNECTED' | 'DISCONNECTED' | 'AUTH_FAILED' | 'STOPPED';

export interface SyncControllerListener {
  onState?(state: ConnectionState, detail: string | null): void;
  onAck?(ack: Ack): void;
  onSnapshot?(version: number, data: string): void;
  onLatency?(millis: number): void;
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
  state: ConnectionState = 'DISCONNECTED';

  constructor(
    private readonly info: PairingInfo,
    private readonly deviceId: string,
    private readonly deviceName: string,
    private readonly connect: () => Promise<Pipe>,
    private readonly listener: SyncControllerListener = {},
    private readonly ackTimeoutMs = 6_000,
  ) {}

  get pendingCount(): number { return this.outbox.length + (this.inFlight ? 1 : 0); }

  start() {
    if (this.running) return;
    this.running = true;
    void this.connectLoop();
  }

  stop() {
    this.running = false;
    const c = this.conn;
    if (c) c.sendFinalAndClose(Msg.bye('controller stopped'), 'controller stopped');
    this.setState('STOPPED', null);
    this.wake?.();
  }

  send(command: Command) {
    this.outbox.push(command);
    this.pump();
  }

  private setState(s: ConnectionState, detail: string | null) {
    this.state = s;
    this.listener.onState?.(s, detail);
  }

  private sleep(ms: number) {
    return new Promise<void>((r) => { const t = setTimeout(() => { this.wake = null; r(); }, ms); this.wake = () => { clearTimeout(t); this.wake = null; r(); }; });
  }

  private async connectLoop() {
    let backoff = 500;
    while (this.running) {
      this.setState('CONNECTING', this.info.room);
      let c: FrameConnection | null = null;
      try {
        c = new FrameConnection(await this.connect());
        const authError = await this.handshake(c);
        if (authError != null) {
          c.close();
          this.setState('AUTH_FAILED', authError);
          this.running = false;
          return;
        }
        this.conn = c;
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
      await this.sleep(backoff);
      backoff = Math.min(backoff * 2, 5_000);
    }
  }

  /** Returns null on success or a human-readable reason. */
  private async handshake(c: FrameConnection): Promise<string | null> {
    const nonceC = nonce();
    c.sendRaw({ t: 'hello', v: 1, deviceId: this.deviceId, deviceName: this.deviceName, nonce: nonceC, key: this.info.keyKind === 'CODE' ? 'code' : 'qr' });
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
    return null;
  }

  private pump() {
    const c = this.conn;
    if (!c || !this.running || c.closed) return;
    const now = Date.now();
    if (this.inFlight && now - this.inFlightSentAt > this.ackTimeoutMs) {
      // No ack in time: treat the link as dead; reconnect will resend.
      c.close('Ack timeout');
      return;
    }
    if (!this.inFlight && this.outbox.length > 0) {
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
      switch (strOrNull(m, 't')) {
        case 'ack': {
          const a = Msg.parseAck(m);
          if (this.inFlight?.id === a.commandId) this.inFlight = null;
          this.listener.onAck?.(a);
          this.pump();
          break;
        }
        case 'snapshot': this.listener.onSnapshot?.(numOrNull(m, 'version') ?? 0, str(m, 'data')); break;
        case 'pong': this.listener.onLatency?.(Date.now() - (numOrNull(m, 'at') ?? 0)); break;
        case 'bye': throw new Error(strOrNull(m, 'reason') ?? 'Disconnected by camera phone');
        default: break;
      }
    }
  }
}
