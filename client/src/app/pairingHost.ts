/*
 * Runs on the camera phone (port of PairingHost.kt): sync host + relay connection + QR payload.
 * Only scoring/graphics commands travel over this link — never video and never the stream key.
 *
 * Browsers cannot accept incoming connections, so instead of a LAN socket + mDNS the phones meet in a
 * room on the gateway relay (which may itself run on a laptop on the same Wi-Fi — no internet needed).
 * Everything stays end-to-end authenticated with the pairing secret; the relay sees only opaque frames.
 * The pairing session is kept (encrypted) so a page refresh does not break paired controllers.
 */
import { MatchCommandHandler, PairingInfo, PairingSecrets, RelayHost, SyncHost, b64url, newRoomId, randomBytes, type Json } from '../core/sync';
import { CARD_TYPE_LIST, type CardType } from '../core/overlay';
import type { LiveMatch } from './live';
import type { SecureStore } from '../data/secure';
import { Observable } from '../data/settings';

export interface HostStatus { running: boolean; online: boolean; room: string | null; devices: { id: string; name: string }[]; lastError: string | null }

interface Saved { matchId: string; room: string; token: string; secrets: ReturnType<typeof PairingSecrets.toJson>; trustedDevices?: string[] }

export class PairingHost {
  readonly status = new Observable<HostStatus>({ running: false, online: false, room: null, devices: [], lastError: null });
  private host: SyncHost | null = null;
  private relay: RelayHost | null = null;
  private secrets: PairingSecrets | null = null;
  private room = '';
  private token = '';
  private starting: Promise<void> | null = null;
  private lifecycle = 0;

  constructor(private readonly live: LiveMatch, private readonly gatewayBase: () => string, private readonly secure: SecureStore, private readonly appBase: string) {}

  get manualCode(): string { return this.secrets?.manualCode ?? ''; }
  get expiresAt(): number { return this.secrets?.expiresAtMillis ?? 0; }
  get roomId(): string { return this.room; }

  start(): Promise<void> {
    if (!this.starting) this.starting = this.startOnce(this.lifecycle).finally(() => { this.starting = null; });
    return this.starting;
  }
  private async startOnce(lifecycle: number): Promise<void> {
    if (this.host) return;
    let saved: Saved | null = null;
    try { const j = await this.secure.get(this.secureKey()); if (j) saved = JSON.parse(j) as Saved; } catch { saved = null; }
    if (lifecycle !== this.lifecycle) return;
    if (saved && saved.matchId === this.live.matchId) {
      this.room = saved.room; this.token = saved.token; this.secrets = PairingSecrets.fromJson(saved.secrets);
    } else {
      this.room = newRoomId(); this.token = b64url(randomBytes(24)); this.secrets = PairingSecrets.generate();
    }
    const handler = new MatchCommandHandler(() => this.live.engine, () => this.live.changed(), (p) => this.handleGraphics(p));
    this.host = new SyncHost(this.secrets, {
      handle: (device, command) => this.live.remoteCommand(`${this.room}|${command.id}`, () => handler.handle(device, command)),
      snapshot: () => handler.snapshot(),
    }, {
      onDeviceConnected: () => { this.refresh(null); void this.save().catch((error) => this.refresh(`Could not preserve paired device: ${(error as Error).message}`)); },
      onDeviceDisconnected: (_id, reason) => this.refresh(reason),
      onAuthFailed: (_r, reason) => this.refresh(reason),
      onError: (reason) => this.refresh(reason),
    });
    if (saved?.trustedDevices && Array.isArray(saved.trustedDevices)) this.host.restoreTrustedDevices(saved.trustedDevices);
    try { await this.save(); } catch (error) { this.host?.stop(); this.host = null; throw error; }
    if (lifecycle !== this.lifecycle) { this.host?.stop(); this.host = null; return; }
    this.relay = new RelayHost(this.gatewayBase(), this.room, this.token, (pipe, remote) => this.host?.accept(pipe, remote));
    this.relay.onStatus = (online, detail) => this.status.set({ ...this.status.value, online, lastError: online ? null : detail, devices: this.host?.connectedDevices ?? [] });
    this.status.set({ running: true, online: false, room: this.room, devices: [], lastError: null });
    this.relay.start();
  }

  private secureKey() { return 'pairing_session'; }
  private async save() {
    if (!this.secrets) return;
    const s: Saved = { matchId: this.live.matchId, room: this.room, token: this.token, secrets: PairingSecrets.toJson(this.secrets), trustedDevices: this.host?.trustedDeviceIds };
    await this.secure.put(this.secureKey(), JSON.stringify(s));
  }

  private refresh(error: string | null) {
    this.status.set({ ...this.status.value, devices: this.host?.connectedDevices ?? [], lastError: error });
  }

  private handleGraphics(payload: Json): boolean {
    const action = typeof payload.action === 'string' ? payload.action : null;
    const arg = typeof payload.arg === 'string' ? payload.arg : null;
    const now = performance.now();
    const c = this.live.composer;
    switch (action) {
      case 'show_card':
        if (arg && (CARD_TYPE_LIST as string[]).includes(arg)) { c.showCard(arg as CardType, now); return true; }
        return false;
      case 'hide_card': c.hideCard(now); return true;
      case 'toggle_scorebar': c.settings = { ...c.settings, showScorebar: !c.settings.showScorebar }; return true;
      default: return false;
    }
  }

  /** Link encoded in the QR code (secret in the #fragment, never sent to any server). */
  qrPayload(): string | null {
    if (!this.secrets) return null;
    return PairingInfo.toUrl(PairingInfo.forQr(this.room, this.secrets, this.live.engine.config.title), this.appBase);
  }

  /** New QR/code after expiry; devices already paired keep working. */
  async renewCode() {
    if (!this.host) return;
    this.secrets = PairingSecrets.generate();
    this.host.setSecrets(this.secrets);
    await this.save();
    this.refresh(null);
  }

  publish() { try { this.host?.publishSnapshot(); } catch (error) { this.refresh(`Snapshot publish failed: ${(error as Error).message}`); } }
  disconnectAll() { this.host?.disconnectAll(); this.refresh(null); }

  /** Revoke every paired phone and start a brand-new room. */
  async forgetDevices() {
    this.stop();
    await this.secure.put(this.secureKey(), null);
    await this.start();
  }

  stop() {
    this.lifecycle++;
    this.relay?.stop(); this.relay = null;
    this.host?.stop(); this.host = null;
    this.status.set({ running: false, online: false, room: null, devices: [], lastError: null });
  }
}
