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
import { RetryableCommandError, type Ack } from '../core/sync/protocol';
import { inningsCues, scorecardCues } from '../core/overlay/scorecards';

export class LiveMatch {
  private _engine: MatchEngine;
  get engine(): MatchEngine { return this._engine; }
  readonly state: Observable<MatchState>;
  readonly composer: OverlayComposer;
  private messageSubs = new Set<(m: string) => void>();
  private persistedIds: string[];
  private persistedEvents: MatchEvent[];
  private remoteApplying = false;
  private uncommittedReceipts = new Map<string, Ack>();
  private auditCount: number;
  private chain: Promise<void> = Promise.resolve();
  /** Persistence failures are surfaced, never swallowed silently. */
  readonly saveError = new Observable<string | null>(null);
  /** Called after any change made through the engine (local UI or the sync host). */
  onChanged: ((s: MatchState) => void) | null = null;

  constructor(config: MatchConfig, events: MatchEvent[], audit: AuditEntry[], private readonly repo: Repository, graphics: GraphicsSettings) {
    this._engine = new MatchEngine(config, events, audit);
    this.persistedIds = events.map((e) => e.id);
    this.persistedEvents = [...events];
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
      // As on TV: the result first, then the summary and every innings' scorecard.
      const d = this.composer.broadcastData;
      if (d) this.composer.playCards(scorecardCues(d), performance.now() + 6000);
    } else if (s.status === 'INNINGS_BREAK' && s.lastHighlights.some((h) => h.type === 'INNINGS_BREAK')) {
      const d = this.composer.broadcastData;
      if (d) this.composer.playCards(inningsCues(d, d.scorecards().length - 1), performance.now() + 6000);
    }
    this.onChanged?.(s);
    if (!this.remoteApplying) this.persist();
  }

  /** Apply once and atomically persist both match changes and the command receipt before ACK. */
  async remoteCommand(key: string, apply: () => Ack): Promise<Ack> {
    try {
      await this.flush();
      const receipt = await this.repo.syncReceipt(this.matchId, key);
      if (receipt) return { commandId: receipt.commandId.slice(receipt.commandId.indexOf('|') + 1), status: receipt.status === 'REJECTED' ? 'REJECTED' : 'DUPLICATE', reason: receipt.reason };
      let result = this.uncommittedReceipts.get(key);
      if (!result) {
        if (this.uncommittedReceipts.size >= 512) throw new Error('Too many uncommitted commands; repair storage before scoring');
        this.remoteApplying = true;
        try { result = apply(); }
        catch (error) { result = { commandId: key.slice(key.indexOf('|') + 1), status: 'REJECTED', reason: (error as Error).message || 'Invalid scoring command' }; }
        finally { this.remoteApplying = false; }
        this.uncommittedReceipts.set(key, result);
      }
      this.persist({ commandId: key, status: result.status, reason: result.reason });
      await this.flush();
      if (this.saveError.value) throw new Error(this.saveError.value);
      this.uncommittedReceipts.delete(key);
      return result;
    } catch (error) { throw new RetryableCommandError(`Score could not be committed; command retained for retry: ${(error as Error).message}`); }
  }

  /** Resolves once everything changed so far is on disk. */
  flush(): Promise<void> { return this.chain; }

  private persist(receipt?: { commandId: string; status: 'APPLIED' | 'DUPLICATE' | 'REJECTED'; reason: string | null }) {
    const events = this.engine.getEvents();
    const audit = this.engine.audit();
    const s = this.engine.state;
    this.chain = this.chain.then(async () => {
      const newAudit = audit.slice(this.auditCount);
      try {
        await this.repo.persistMatch(this.matchId, events, this.persistedIds, newAudit, s, receipt, this.persistedEvents);
        this.persistedIds = events.map((e) => e.id);
        this.persistedEvents = events;
        this.auditCount = audit.length;
        this.saveError.set(null);
      } catch (e) {
        this.saveError.set(`Could not save to this device: ${(e as Error).message}`);
      }
    });
  }
}
