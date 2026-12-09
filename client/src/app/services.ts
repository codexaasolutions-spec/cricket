/*
 * One instance of each long-lived component for the whole app (port of PocketCricketApp.kt).
 */
import { openAppDb, type Db } from '../data/db';
import { Repository } from '../data/repository';
import { AppSettings, Observable } from '../data/settings';
import { SecureStore } from '../data/secure';
import { LiveMatch } from './live';
import { CommentarySpeaker } from './speaker';
import { PairingHost } from './pairingHost';
import { gatewayBase } from './gateway';
import { MatchEngine } from '../core/scoring';

export class Services {
  readonly live = new Observable<LiveMatch | null>(null);
  pairingHost: PairingHost | null = null;
  readonly speaker: CommentarySpeaker;
  private graphicsUnsub: (() => void) | null = null;

  constructor(readonly db: Db, readonly repo: Repository, readonly settings: AppSettings, readonly secure: SecureStore) {
    this.speaker = new CommentarySpeaker(settings);
  }

  static async create(): Promise<Services> {
    const db = await openAppDb();
    // Ask the browser not to evict scoring data under storage pressure.
    try { await navigator.storage?.persist?.(); } catch { /* not supported */ }
    return new Services(db, new Repository(db), new AppSettings(), new SecureStore(db));
  }

  gateway(): string { return gatewayBase(this.settings); }

  async openMatch(matchId: string): Promise<LiveMatch | null> {
    const cur = this.live.value;
    if (cur?.matchId === matchId) return cur;
    const l = await this.repo.loadMatch(matchId);
    if (!l) return null;
    this.closeMatch();
    const lm = new LiveMatch(l.config, l.events, l.audit, this.repo, this.settings.graphics.value);
    this.graphicsUnsub = this.settings.graphics.subscribe((g) => { lm.composer.settings = g; });
    this.speaker.reset();
    this.speaker.onState(lm.state.value);
    lm.onChanged = (s) => { this.pairingHost?.publish(); this.speaker.onState(s); };
    this.live.set(lm);
    // Read local completed records in the background without blocking scoring or opening a new database.
    void (async () => {
      const states = [];
      for (const row of await this.repo.matches()) {
        if (row.id === matchId || row.status !== 'COMPLETED') continue;
        try {
          const saved = await this.repo.loadMatch(row.id);
          if (saved) states.push(new MatchEngine(saved.config, saved.events, saved.audit).state);
        } catch { /* invalid historical record is not used for on-air statistics */ }
      }
      if (this.live.value === lm) { lm.composer.setHistory(states); lm.composer.update(lm.state.value); }
    })().catch(() => lm.notify('Local match history could not be loaded for broadcast statistics.'));
    return lm;
  }

  /** Starts (or returns) the two-phone host for the open match. */
  async startPairing(): Promise<PairingHost | null> {
    const lm = this.live.value;
    if (!lm) return null;
    if (!this.pairingHost) {
      const appBase = location.origin + '/';
      this.pairingHost = new PairingHost(lm, () => this.gateway(), this.secure, appBase);
    }
    await this.pairingHost.start();
    return this.pairingHost;
  }

  stopPairing() { this.pairingHost?.stop(); this.pairingHost = null; }

  closeMatch() {
    this.stopPairing();
    this.graphicsUnsub?.(); this.graphicsUnsub = null;
    this.live.set(null);
  }
}
