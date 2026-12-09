/*
 * The match being scored right now (port of LiveMatch.kt). Shared by the scoring screen, the
 * broadcast studio and the two-phone sync host, so every input path goes through the same rules
 * engine and the same persistence. Writes are serialized; each persist is one IndexedDB transaction,
 * so a refresh or crash never loses a confirmed ball.
 */
import { MatchEngine, applyAutoEvents, type ApplyResult, type AuditEntry, type MatchConfig, type MatchEvent, type MatchState } from '../core/scoring';
import { OverlayComposer, type GraphicsSettings } from '../core/overlay';
import type { Repository } from '../data/repository';
import { Observable } from '../data/settings';

export class LiveMatch {
  private _engine: MatchEngine;
  get engine(): MatchEngine { return this._engine; }
  readonly state: Observable<MatchState>;
  readonly composer: OverlayComposer;
  private messageSubs = new Set<(m: string) => void>();
  private persistedIds: string[];
  private auditCount: number;
  private chain: Promise<void> = Promise.resolve();
  /** Persistence failures are surfaced, never swallowed silently. */
  readonly saveError = new Observable<string | null>(null);
  /** Called after any change made through the engine (local UI or the sync host). */
  onChanged: ((s: MatchState) => void) | null = null;

  constructor(config: MatchConfig, events: MatchEvent[], audit: AuditEntry[], private readonly repo: Repository, graphics: GraphicsSettings) {
    this._engine = new MatchEngine(config, events, audit);
    this.persistedIds = events.map((e) => e.id);
    this.auditCount = audit.length;
    // A match reopened while waiting for an automatic choice (score-only team) continues by itself.
    const auto = applyAutoEvents(this._engine);
    this.state = new Observable(this.engine.state);
    this.composer = new OverlayComposer(graphics);
    this.composer.update(this.engine.state, performance.now());
    if (auto > 0) this.persist();
  }

  /** Corrects match details (names, colours, title, officials). Throws with a readable reason if not allowed. */
  async updateConfig(config: MatchConfig): Promise<void> {
    const next = this._engine.withConfig(config);
    await this.chain;
    await this.repo.updateMatchConfig(config);
    this._engine = next;
    const s = next.state;
    this.state.set(s);
    this.composer.update(s, performance.now());
    this.onChanged?.(s);
  }

  get matchId(): string { return this.engine.config.id; }

  submit(event: MatchEvent): ApplyResult {
    const r = this.engine.apply(event);
    if (r.kind === 'Applied') this.changed();
    return r;
  }
  undo(): MatchEvent | null {
    const e = this.engine.undo();
    if (e) this.changed();
    return e;
  }
  replace(eventId: string, event: MatchEvent): ApplyResult {
    const r = this.engine.replace(eventId, event);
    if (r.kind === 'Applied') this.changed();
    return r;
  }
  delete(eventId: string): ApplyResult {
    const r = this.engine.delete(eventId);
    if (r.kind === 'Applied') this.changed();
    return r;
  }

  onMessage(f: (m: string) => void): () => void { this.messageSubs.add(f); return () => this.messageSubs.delete(f); }
  notify(message: string) { for (const f of this.messageSubs) f(message); }

  /** Engine already mutated (e.g. by the sync handler): publish + persist. */
  changed() {
    // Score-only teams: choose their next batter / bowler before anyone sees the waiting state.
    applyAutoEvents(this.engine);
    const s = this.engine.state;
    this.state.set(s);
    this.composer.update(s, performance.now());
    if (s.status === 'COMPLETED' && s.result && s.lastHighlights.some((h) => h.type === 'MATCH_WON')) {
      this.composer.showCard('MATCH_RESULT', performance.now() + 6000, 15_000);
    }
    this.onChanged?.(s);
    this.persist();
  }

  /** Resolves once everything changed so far is on disk. */
  flush(): Promise<void> { return this.chain; }

  private persist() {
    const events = this.engine.getEvents();
    const audit = this.engine.audit();
    const s = this.engine.state;
    this.chain = this.chain.then(async () => {
      const newAudit = audit.slice(this.auditCount);
      try {
        await this.repo.persistMatch(this.matchId, events, this.persistedIds, newAudit, s);
        this.persistedIds = events.map((e) => e.id);
        this.auditCount = audit.length;
        this.saveError.set(null);
      } catch (e) {
        this.saveError.set(`Could not save to this device: ${(e as Error).message}`);
      }
    });
  }
}
