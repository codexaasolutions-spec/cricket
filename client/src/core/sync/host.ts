// Port of sync/SyncServer.kt. Runs on the camera (broadcast) phone. Accepts authenticated scoring
// controllers, applies their commands exactly once and pushes the resulting match snapshot back.
// Streaming never depends on this: if a controller disappears, broadcasting and local scoring continue.
import { equalsConstantTime, hmac, hmacB64, nonce, utf8 } from './crypto';
import { FrameConnection, Msg, ProtocolError, RetryableCommandError, ack, numOrNull, str, strOrNull, type Ack, type Command, type Json, type Pipe } from './protocol';
import { SnapshotSender, snapshotFrames } from './snapshots';
import { PairingSecrets } from './pairing';

export interface CommandHandler {
  handle(deviceId: string, command: Command): Ack | Promise<Ack>;
  /** Full current match snapshot sent to controllers (normally encodeMatch). */
  snapshot(): string;
}

export interface SyncHostListener {
  onError?(reason: string): void;
  onDeviceConnected?(deviceId: string, deviceName: string): void;
  onDeviceDisconnected?(deviceId: string, reason: string): void;
  onAuthFailed?(remote: string, reason: string): void;
}

export class SyncHost {
  private running = true;
  private sessions = new Set<Session>();
  private trustedDevices = new Set<string>();
  private processed = new Map<string, Ack>();
  private failedAttempts: number[] = [];
  snapshotVersion = 0;
  readonly epoch = nonce();
  private publishPending = false;
  private publishedData: string | null = null;
  private commandChain: Promise<unknown> = Promise.resolve();

  constructor(
    private secrets: PairingSecrets,
    private readonly handler: CommandHandler,
    private readonly listener: SyncHostListener = {},
    private readonly clock: () => number = Date.now,
    readonly heartbeatTimeoutMs = 15_000,
  ) {}

  get connectedDevices(): { id: string; name: string }[] {
    return [...this.sessions].filter((s) => s.deviceId != null).map((s) => ({ id: s.deviceId!, name: s.deviceName! }));
  }
  get pairing(): PairingSecrets { return this.secrets; }
  get trustedDeviceIds(): string[] { return [...this.trustedDevices]; }
  restoreTrustedDevices(ids: string[]) { this.trustedDevices = new Set(ids.filter((id) => typeof id === 'string' && id.length <= 64)); }
  /** New QR/code (e.g. "Show new code"); already-trusted devices keep working. */
  setSecrets(s: PairingSecrets) { this.secrets = s; }

  /** Hands a new incoming connection to the host (one per controller). */
  accept(pipe: Pipe, remote = 'relay') {
    if (!this.running) { pipe.close('Host stopped'); return; }
    void new Session(this, new FrameConnection(pipe), remote).run();
  }

  stop() {
    this.running = false;
    for (const s of this.sessions) s.close('Host stopped');
    this.sessions.clear();
  }
  disconnectAll(reason = 'Disconnected by host') { for (const s of this.sessions) s.close(reason); }
  forgetAllDevices() { this.trustedDevices.clear(); for (const s of this.sessions) s.close('Pairing revoked'); }

  /** Push the latest snapshot to every controller; call after local (camera-phone) scoring too. */
  publishSnapshot() {
    if (this.publishPending || !this.running) return;
    this.publishPending = true;
    queueMicrotask(() => {
      this.publishPending = false;
      if (!this.running) return;
      try {
      const data = this.handler.snapshot();
      if (data === this.publishedData) return;
      this.publishedData = data;
      const version = ++this.snapshotVersion;
      for (const s of this.sessions) s.sendSnapshot(version, data);
      } catch (error) {
        const reason = `Could not publish scoring snapshot: ${(error as Error).message}`;
        this.listener.onError?.(reason);
        for (const session of this.sessions) session.close(reason);
      }
    });
  }

  /* ---- internals used by Session ---- */
  get isRunning() { return this.running; }
  rateLimited(now: number): boolean {
    this.failedAttempts = this.failedAttempts.filter((t) => now - t <= 60_000);
    return this.failedAttempts.length >= 5;
  }
  recordFailure(now: number) { this.failedAttempts.push(now); }
  now() { return this.clock(); }
  isTrusted(id: string) { return this.trustedDevices.has(id); }
  trust(id: string) { this.trustedDevices.add(id); }
  addSession(s: Session) {
    for (const o of this.sessions) if (o !== s && o.deviceId === s.deviceId) o.close('Replaced by new connection');
    this.sessions.add(s);
  }
  removeSession(s: Session) { this.sessions.delete(s); }
  emit = {
    connected: (id: string, name: string) => this.listener.onDeviceConnected?.(id, name),
    disconnected: (id: string, reason: string) => this.listener.onDeviceDisconnected?.(id, reason),
    authFailed: (remote: string, reason: string) => this.listener.onAuthFailed?.(remote, reason),
  };
  handleCommand(deviceId: string, cmd: Command): Promise<Ack> {
    const work = this.commandChain.then(() => this.applyCommand(deviceId, cmd));
    this.commandChain = work.catch(() => undefined);
    return work;
  }
  private async applyCommand(deviceId: string, cmd: Command): Promise<Ack> {
    const prior = this.processed.get(cmd.id);
    if (prior) return ack(cmd.id, prior.status === 'REJECTED' ? 'REJECTED' : 'DUPLICATE', prior.reason);
    let a: Ack;
    try { a = await this.handler.handle(deviceId, cmd); } catch (e) {
      if (e instanceof RetryableCommandError) throw e;
      a = ack(cmd.id, 'REJECTED', (e as Error).message || 'Invalid command');
    }
    this.processed.set(cmd.id, a);
    if (this.processed.size > 10_000) this.processed.delete(this.processed.keys().next().value as string);
    return a;
  }
  snapshotData() { return this.handler.snapshot(); }
}

class Session {
  private delta = false;
  private chunked = false;
  private snapshots = new SnapshotSender();
  private snapshotSending = false;
  private pendingSnapshot: { version: number; data: string } | null = null;
  deviceId: string | null = null;
  deviceName: string | null = null;
  constructor(private readonly host: SyncHost, private readonly conn: FrameConnection, private readonly remote: string) {}

  async run() {
    try {
      if (!(await this.handshake())) { this.conn.close('Auth failed'); return; }
      if (!this.host.isRunning) { this.conn.close('Host stopped'); return; }
      this.host.addSession(this);
      this.host.emit.connected(this.deviceId!, this.deviceName!);
      this.sendSnapshot(this.host.snapshotVersion, this.host.snapshotData());
      await this.loop();
      if (this.deviceId) this.host.emit.disconnected(this.deviceId, 'Controller left');
    } catch (e) {
      if (this.deviceId) this.host.emit.disconnected(this.deviceId, (e as Error).message || 'Disconnected');
    } finally {
      this.host.removeSession(this);
      this.conn.close();
    }
  }

  private async handshake(): Promise<boolean> {
    const h = this.host;
    if (h.rateLimited(h.now())) {
      this.conn.sendRaw({ t: 'error', reason: 'Too many failed attempts. Wait a minute.' });
      h.emit.authFailed(this.remote, 'rate limited');
      return false;
    }
    const hello = await this.conn.receiveRaw(h.heartbeatTimeoutMs);
    this.delta = Array.isArray(hello.features) && hello.features.includes('snapshot_delta_v1');
    this.chunked = Array.isArray(hello.features) && hello.features.includes('snapshot_chunks_v1');
    if (strOrNull(hello, 't') !== 'hello' || numOrNull(hello, 'v') !== 1) throw new ProtocolError('Bad hello');
    const devId = str(hello, 'deviceId').slice(0, 64);
    const devName = str(hello, 'deviceName').slice(0, 64);
    const nonceC = str(hello, 'nonce').slice(0, 64);
    const kind = strOrNull(hello, 'key') ?? 'qr';
    const secrets = h.pairing;
    const secret = kind === 'code' ? utf8(secrets.manualCode) : secrets.qrSecret;
    const nonceS = nonce();
    this.conn.sendRaw({ t: 'challenge', nonce: nonceS });
    const auth = await this.conn.receiveRaw(h.heartbeatTimeoutMs);
    const expected = await hmacB64(secret, `auth|${nonceC}|${nonceS}|${devId}`);
    const proof = strOrNull(auth, 'proof') ?? '';
    const ok = strOrNull(auth, 't') === 'auth' && equalsConstantTime(expected, proof);
    const expiredForNewDevice = PairingSecrets.isExpired(secrets, h.now()) && !h.isTrusted(devId);
    if (!ok || expiredForNewDevice) {
      if (!ok) h.recordFailure(h.now());
      const reason = !ok ? 'Wrong pairing code' : 'Pairing code expired. Show a new QR code.';
      this.conn.sendRaw({ t: 'error', reason });
      h.emit.authFailed(this.remote, reason);
      return false;
    }
    h.trust(devId);
    this.deviceId = devId;
    this.deviceName = devName;
    this.conn.sendRaw({ t: 'welcome', epoch: h.epoch, proof: await hmacB64(secret, `srv|${nonceS}|${nonceC}`) });
    this.conn.sessionKey = await hmac(secret, `session|${nonceC}|${nonceS}`);
    return true;
  }

  private async loop() {
    while (this.host.isRunning && !this.conn.closed) {
      const m: Json = await this.conn.receive(this.host.heartbeatTimeoutMs);
      switch (strOrNull(m, 't')) {
        case 'ping': this.sendSafe(Msg.pong(numOrNull(m, 'at') ?? 0)); break;
        case 'snapshot_request': this.snapshots.reset(); this.sendSnapshot(this.host.snapshotVersion, this.host.snapshotData()); break;
        case 'cmd': {
          const cmd = Msg.parseCommand(m);
          const a = await this.host.handleCommand(this.deviceId!, cmd);
          this.sendSafe(Msg.ack(a));
          if (a.status === 'APPLIED' || a.status === 'DUPLICATE') this.host.publishSnapshot();
          break;
        }
        case 'bye': return;
        default: break;
      }
    }
  }

  sendSafe(o: Json) { this.conn.send(o).catch(() => this.conn.close()); }

  sendSnapshot(version: number, data: string) {
    this.pendingSnapshot = { version, data };
    if (this.snapshotSending || this.conn.closed) return;
    const next = this.pendingSnapshot;
    this.pendingSnapshot = null; this.snapshotSending = true;
    void (async () => {
      const frame = this.snapshots.encode(next.version, next.data, this.host.epoch, this.delta);
      for (const part of snapshotFrames(frame, this.chunked)) await this.conn.send(part);
    })()
      .catch((error) => this.conn.close(`Snapshot send failed: ${(error as Error).message}`))
      .finally(() => {
        this.snapshotSending = false;
        const pending = this.pendingSnapshot;
        if (pending) this.sendSnapshot(pending.version, pending.data);
      });
  }

  close(reason: string) {
    this.conn.sendFinalAndClose(Msg.bye(reason), reason);
  }
}
