/*
 * Event-sourced match engine (port of MatchEngine.kt). The ordered event list is the single
 * source of truth; the state is rebuilt by replay after every change, which makes undo and editing
 * an earlier ball exactly as correct as live scoring.
 */
import { RuleViolation } from './model';
import type { MatchConfig, MatchEvent } from './model';
import { MatchState } from './state';
import { reduce } from './rules';
import { DISMISSALS, LEAVE_KINDS } from './model';
import { uuid } from '../util';

/** Ids of events the app chose automatically (batter/bowler for score-only teams). */
export const AUTO_EVENT_PREFIX = 'auto-';
export const isAutoEvent = (e: MatchEvent): boolean => e.id.startsWith(AUTO_EVENT_PREFIX);

export type ApplyResult =
  | { kind: 'Applied'; state: MatchState }
  | { kind: 'Duplicate'; state: MatchState }
  | { kind: 'Rejected'; reason: string };

export interface AuditEntry {
  at: number;
  action: string;
  eventId: string;
  detail: string;
}

function replay(config: MatchConfig, list: readonly MatchEvent[]): MatchState {
  const s = new MatchState(config);
  for (const e of list) reduce(s, e);
  return s;
}

export class MatchEngine {
  private events: MatchEvent[] = [];
  private ids = new Set<string>();
  private auditLog: AuditEntry[] = [];
  private _state: MatchState;

  constructor(readonly config: MatchConfig, initialEvents: readonly MatchEvent[] = [], initialAudit: readonly AuditEntry[] = []) {
    const s = replay(config, initialEvents);
    this.events.push(...initialEvents);
    for (const e of initialEvents) this.ids.add(e.id);
    this.auditLog.push(...initialAudit);
    this._state = s;
  }

  get state(): MatchState {
    return this._state;
  }

  getEvents(): MatchEvent[] {
    return [...this.events];
  }
  lastEvent(): MatchEvent | null {
    return this.events[this.events.length - 1] ?? null;
  }
  audit(): AuditEntry[] {
    return [...this.auditLog];
  }
  contains(eventId: string): boolean {
    return this.ids.has(eventId);
  }

  apply(event: MatchEvent): ApplyResult {
    if (this.ids.has(event.id)) return { kind: 'Duplicate', state: this._state };
    try {
      const s = replay(this.config, [...this.events, event]);
      this.events.push(event);
      this.ids.add(event.id);
      this._state = s;
      if (event.type === 'Ball' || event.type === 'Penalty') this.auditLog.push({ at: event.at, action: 'add', eventId: event.id, detail: MatchEngine.describe(event) });
      return { kind: 'Applied', state: s };
    } catch (v) {
      if (v instanceof RuleViolation) return { kind: 'Rejected', reason: v.message || 'Not allowed' };
      throw v;
    }
  }

  /**
   * Same match with corrected details (names, colours, title, officials …). Teams, players (ids) and
   * rules must stay the same, so every recorded ball keeps its meaning; the history is replayed to verify.
   */
  withConfig(config: MatchConfig): MatchEngine {
    const sameIds = (a: { id: string }[], b: { id: string }[]) => a.length === b.length && a.every((x, i) => x.id === b[i].id);
    const o = this.config;
    if (config.id !== o.id || config.teamA.id !== o.teamA.id || config.teamB.id !== o.teamB.id) throw new RuleViolation('Teams cannot be swapped in a started match');
    if (!sameIds(config.teamA.players, o.teamA.players) || !sameIds(config.teamB.players, o.teamB.players)) throw new RuleViolation('Players cannot be added or removed in a started match');
    if (config.teamA.scoreOnly !== o.teamA.scoreOnly || config.teamB.scoreOnly !== o.teamB.scoreOnly) throw new RuleViolation('Score-only setting cannot change in a started match');
    if (JSON.stringify(config.rules) !== JSON.stringify(o.rules)) throw new RuleViolation('Match rules cannot change here');
    return new MatchEngine(config, this.events, this.auditLog);
  }

  /** The most recent event the scorer entered (automatic selections for score-only teams are skipped). */
  lastUserEvent(): MatchEvent | null {
    for (let i = this.events.length - 1; i >= 0; i--) if (!isAutoEvent(this.events[i])) return this.events[i];
    return null;
  }

  /**
   * Removes the most recent event the scorer entered, together with any automatic selections made
   * after it (score-only teams), so undo never gets stuck re-applying an automatic choice.
   * Returns the removed scorer event, or null if nothing to undo.
   */
  undo(now: number = Date.now()): MatchEvent | null {
    if (this.events.length === 0) return null;
    let last: MatchEvent;
    do {
      last = this.events.pop()!;
      this.ids.delete(last.id);
      this.auditLog.push({ at: now, action: 'undo', eventId: last.id, detail: MatchEngine.describe(last) });
    } while (isAutoEvent(last) && this.events.length > 0);
    this._state = replay(this.config, this.events);
    return last;
  }

  /**
   * Replaces an earlier event (typically a ball) and re-validates everything after it.
   * If any later event becomes illegal the edit is rejected and nothing changes.
   */
  replace(eventId: string, replacement: MatchEvent, now: number = Date.now()): ApplyResult {
    const idx = this.events.findIndex((e) => e.id === eventId);
    if (idx < 0) return { kind: 'Rejected', reason: 'Event not found' };
    if (replacement.id !== eventId && this.ids.has(replacement.id)) return { kind: 'Rejected', reason: 'Duplicate event id' };
    const candidate = [...this.events];
    candidate[idx] = replacement;
    try {
      const s = replay(this.config, candidate);
      const old = this.events[idx];
      this.events[idx] = replacement;
      this.ids.delete(eventId);
      this.ids.add(replacement.id);
      this._state = s;
      this.auditLog.push({ at: now, action: 'edit', eventId, detail: `${MatchEngine.describe(old)} -> ${MatchEngine.describe(replacement)}` });
      return { kind: 'Applied', state: s };
    } catch (v) {
      if (v instanceof RuleViolation) return { kind: 'Rejected', reason: `Edit makes a later entry invalid: ${v.message}` };
      throw v;
    }
  }

  /** Deletes one event from anywhere in the history, if the rest stays valid. */
  delete(eventId: string, now: number = Date.now()): ApplyResult {
    const idx = this.events.findIndex((e) => e.id === eventId);
    if (idx < 0) return { kind: 'Rejected', reason: 'Event not found' };
    const candidate = [...this.events];
    candidate.splice(idx, 1);
    try {
      const s = replay(this.config, candidate);
      const [old] = this.events.splice(idx, 1);
      this.ids.delete(eventId);
      this._state = s;
      this.auditLog.push({ at: now, action: 'delete', eventId, detail: MatchEngine.describe(old) });
      return { kind: 'Applied', state: s };
    } catch (v) {
      if (v instanceof RuleViolation) return { kind: 'Rejected', reason: `Removing it makes a later entry invalid: ${v.message}` };
      throw v;
    }
  }

  /** Dry-run validation used by the UI to grey out impossible buttons. Null = accepted. */
  wouldAccept(event: MatchEvent): string | null {
    try {
      replay(this.config, [...this.events, event]);
      return null;
    } catch (v) {
      if (v instanceof RuleViolation) return v.message;
      return v instanceof Error ? v.message : String(v);
    }
  }

  static newId(): string {
    return uuid();
  }

  static describe(e: MatchEvent): string {
    switch (e.type) {
      case 'Ball': {
        let s = `${e.input.extra.toLowerCase()} ${e.input.runs}`;
        if (e.input.boundary) s += ' boundary';
        if (e.input.wicket) s += ` wicket:${DISMISSALS[e.input.wicket.kind].label}`;
        return s;
      }
      case 'StartInnings':
        return `start innings ${e.battingTeamId}`;
      case 'ChangeBowler':
        return `bowler ${e.bowlerId}`;
      case 'NewBatter':
        return `batter ${e.batterId}`;
      case 'SwapStrike':
        return 'swap strike';
      case 'Penalty':
        return `penalty ${e.runs} to ${e.teamId}`;
      case 'BatterLeaves':
        return `${e.batterId} ${LEAVE_KINDS[e.kind].label}`;
      case 'EndInnings':
        return `end innings (${e.reason})`;
      case 'ReviseTarget':
        return `revise ${e.overs} overs target ${e.target}`;
      case 'Abandon':
        return `abandon (${e.reason})`;
      case 'SetPlayerOfMatch':
        return `player of match ${e.playerId}`;
      case 'CommentaryNote':
        return 'note';
    }
  }
}
