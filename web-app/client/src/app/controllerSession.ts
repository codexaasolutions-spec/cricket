/*
 * Runs on the scoring (second) phone (port of ControllerSession.kt). Keeps a mirror of the match
 * rebuilt from the camera phone's snapshots, validates input locally for instant feedback, and sends
 * commands with unique ids. The camera phone remains the single source of truth.
 */
import { MatchCommandHandler, SyncController, connectControllerPipe, CommandKind, type ConnectionState, type PairingInfo } from '../core/sync';
import { MatchEngine, decodeMatch, encodeEvent, type MatchEvent, type MatchState } from '../core/scoring';
import type { CardType } from '../core/overlay';
import { Observable } from '../data/settings';
import { uuid } from '../core/util';

export class ControllerSession {
  readonly connection = new Observable<{ state: ConnectionState; detail: string | null }>({ state: 'DISCONNECTED', detail: null });
  readonly state = new Observable<MatchState | null>(null);
  readonly pending = new Observable(0);
  readonly latency = new Observable(-1);
  private messageSubs = new Set<(m: string) => void>();
  mirror: MatchEngine | null = null;
  private client: SyncController;

  constructor(readonly info: PairingInfo, gatewayBase: string, deviceId: string, deviceName: string) {
    this.client = new SyncController(info, deviceId, deviceName, () => connectControllerPipe(gatewayBase, info.room), {
      onState: (state, detail) => { this.connection.set({ state, detail }); this.refreshPending(); },
      onAck: (ack) => {
        this.refreshPending();
        if (ack.status === 'REJECTED') this.emit(ack.reason ?? 'Rejected by camera phone');
      },
      onSnapshot: (_v, data) => {
        try {
          const { config, events } = decodeMatch(data);
          const e = new MatchEngine(config, events);
          this.mirror = e;
          this.state.set(e.state);
        } catch { this.emit('Could not read match from camera phone'); }
      },
      onLatency: (ms) => this.latency.set(ms),
    });
  }

  onMessage(f: (m: string) => void): () => void { this.messageSubs.add(f); return () => { this.messageSubs.delete(f); }; }
  private emit(m: string) { for (const f of this.messageSubs) f(m); }
  private refreshPending() { this.pending.set(this.client.pendingCount); }

  start() { this.client.start(); }
  stop() { this.client.stop(); }

  /** Validates against the mirror first so impossible input is refused instantly, offline. */
  submit(event: MatchEvent): string | null {
    // With commands still in flight the mirror is behind; the camera phone validates instead.
    if (this.client.pendingCount === 0 && this.mirror) {
      const why = this.mirror.wouldAccept(event);
      if (why) return why;
    }
    this.client.send(MatchCommandHandler.eventCommand(uuid(), event));
    this.refreshPending();
    return null;
  }

  undo() {
    this.client.send(MatchCommandHandler.undoCommand(uuid(), this.mirror?.lastEvent()?.id ?? null));
    this.refreshPending();
  }

  replace(targetId: string, event: MatchEvent) {
    this.client.send({ id: uuid(), kind: CommandKind.REPLACE, payload: { targetId, event: encodeEvent(event) } });
    this.refreshPending();
  }

  showCard(type: CardType) { this.client.send(MatchCommandHandler.graphicsCommand(uuid(), 'show_card', type)); }
  hideCard() { this.client.send(MatchCommandHandler.graphicsCommand(uuid(), 'hide_card')); }
  toggleScorebar() { this.client.send(MatchCommandHandler.graphicsCommand(uuid(), 'toggle_scorebar')); }
}
