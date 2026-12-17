// Port of sync/MatchCommandHandler.kt — every controller command is validated by the same rules engine
// as local scoring, so a controller can never push an illegal state.
import { decodeEvent, encodeEvent, encodeMatch } from '../scoring/codec';
import type { MatchEngine } from '../scoring/engine';
import type { MatchEvent } from '../scoring/model';
import { CommandKind, ack, type Ack, type Command, type Json } from './protocol';
import type { CommandHandler } from './host';

export class MatchCommandHandler implements CommandHandler {
  private cachedState: unknown = null;
  private cachedSnapshot = '';
  constructor(
    private readonly engineProvider: () => MatchEngine,
    private readonly onApplied: (engine: MatchEngine) => void = () => undefined,
    private readonly onGraphics: (payload: Json) => boolean = () => false,
  ) {}

  handle(_deviceId: string, command: Command): Ack {
    const engine = this.engineProvider();
    const p = command.payload;
    switch (command.kind) {
      case CommandKind.EVENT: {
        const r = engine.apply(decodeEvent(p.event));
        if (r.kind === 'Applied') { this.onApplied(engine); return ack(command.id, 'APPLIED'); }
        if (r.kind === 'Duplicate') return ack(command.id, 'DUPLICATE');
        return ack(command.id, 'REJECTED', r.reason);
      }
      case CommandKind.UNDO: {
        // Undo only if the controller is undoing what it last saw.
        const expectedLast = typeof p.lastEventId === 'string' ? p.lastEventId : null;
        const actualLast = engine.lastEvent()?.id ?? null;
        if (expectedLast !== actualLast) return ack(command.id, 'REJECTED', 'Score changed on the camera phone; refresh and try again');
        if (engine.undo() != null) { this.onApplied(engine); return ack(command.id, 'APPLIED'); }
        return ack(command.id, 'REJECTED', 'Nothing to undo');
      }
      case CommandKind.REPLACE: {
        if (typeof p.targetId !== 'string') return ack(command.id, 'REJECTED', 'Missing targetId');
        const r = engine.replace(p.targetId, decodeEvent(p.event));
        if (r.kind === 'Applied') { this.onApplied(engine); return ack(command.id, 'APPLIED'); }
        if (r.kind === 'Rejected') return ack(command.id, 'REJECTED', r.reason);
        return ack(command.id, 'DUPLICATE');
      }
      case CommandKind.GRAPHICS:
        return this.onGraphics(p) ? ack(command.id, 'APPLIED') : ack(command.id, 'REJECTED', 'Unknown graphics action');
      default:
        return ack(command.id, 'REJECTED', 'Unknown command');
    }
  }

  snapshot(): string {
    const e = this.engineProvider();
    if (e.state !== this.cachedState) {
      this.cachedState = e.state;
      this.cachedSnapshot = encodeMatch(e.config, e.getEvents());
    }
    return this.cachedSnapshot;
  }

  static eventCommand(id: string, event: MatchEvent): Command {
    return { id, kind: CommandKind.EVENT, payload: { event: encodeEvent(event) } };
  }
  static undoCommand(id: string, lastEventId: string | null): Command {
    return { id, kind: CommandKind.UNDO, payload: { lastEventId } };
  }
  static replaceCommand(id: string, targetId: string, event: MatchEvent): Command {
    return { id, kind: CommandKind.REPLACE, payload: { targetId, event: encodeEvent(event) } };
  }
  static graphicsCommand(id: string, action: string, arg: string | null = null): Command {
    return { id, kind: CommandKind.GRAPHICS, payload: { action, arg } };
  }
}
