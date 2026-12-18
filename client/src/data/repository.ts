/*
 * Repository: port of Repository.kt over IndexedDB. Every write is a transaction; listeners are
 * told which tables changed so screens refresh like Room's Flow queries did.
 */
import type { Db, EventRow, MatchRow, PlayerRow, RecordingRow, TeamRow } from './db';
import { draftFromJson, draftToJson, newDraft, type MatchDraft } from './draft';
import {
  CodecError, MatchConfig, MatchEngine, decodeConfig, decodeEvent, encodeConfig, encodeEvent, encodeMatch, decodeMatch, matchRules,
  PLAYER_ROLES, playerRef, scoreOnlyPlayers, teamSheet, type AuditEntry, type MatchEvent, type MatchState, type PlayerRole, type TeamSheet,
} from '../core/scoring';
import { uuid } from '../core/util';

export type Table = 'teams' | 'players' | 'matches' | 'events' | 'media' | 'recordings';
type Listener = (tables: Set<Table>) => void;

export class Repository {
  private listeners = new Set<Listener>();
  constructor(readonly db: Db) {}

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  private emit(...t: Table[]) {
    const s = new Set(t);
    for (const l of this.listeners) l(s);
  }

  /* ---------------------------------------------------------------- teams */

  async teams(): Promise<TeamRow[]> {
    return (await this.db.getAll('teams')).sort((a, b) => a.name.localeCompare(b.name));
  }
  team(id: string): Promise<TeamRow | undefined> {
    return this.db.get('teams', id);
  }
  async players(teamId: string): Promise<PlayerRow[]> {
    const ps = await this.db.getAllFromIndex('players', 'teamId', teamId);
    return ps.sort((a, b) => a.orderIndex - b.orderIndex || a.name.localeCompare(b.name));
  }
  async allPlayers(): Promise<PlayerRow[]> {
    return (await this.db.getAll('players')).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Saves a team and its full squad (players not in the list are removed), in one transaction. */
  async saveTeam(t: TeamRow, players: PlayerRow[]): Promise<void> {
    if (!t.name.trim()) throw new Error('Team name is required');
    const tx = this.db.transaction(['teams', 'players'], 'readwrite');
    await tx.objectStore('teams').put(t);
    const ps = tx.objectStore('players');
    const existing = await ps.index('teamId').getAllKeys(t.id);
    const keep = new Set(players.map((p) => p.id));
    for (const id of existing) if (!keep.has(id)) await ps.delete(id);
    for (let i = 0; i < players.length; i++) await ps.put({ ...players[i], teamId: t.id, orderIndex: i });
    await tx.done;
    this.emit('teams', 'players');
  }

  async upsertPlayer(p: PlayerRow): Promise<void> {
    await this.db.put('players', p);
    this.emit('players');
  }
  async deletePlayer(id: string): Promise<void> {
    const p = await this.db.get('players', id);
    await this.db.delete('players', id);
    if (p?.photoPath) await this.db.delete('media', p.photoPath);
    this.emit('players', 'media');
  }

  /** Deletes a team and its players (Room's ON DELETE CASCADE), plus their images. */
  async deleteTeam(id: string): Promise<void> {
    const tx = this.db.transaction(['teams', 'players', 'media'], 'readwrite');
    const t = await tx.objectStore('teams').get(id);
    if (t?.logoPath) await tx.objectStore('media').delete(t.logoPath);
    const ps = await tx.objectStore('players').index('teamId').getAll(id);
    for (const p of ps) {
      if (p.photoPath) await tx.objectStore('media').delete(p.photoPath);
      await tx.objectStore('players').delete(p.id);
    }
    await tx.objectStore('teams').delete(id);
    await tx.done;
    this.emit('teams', 'players', 'media');
  }

  /* ---------------------------------------------------------------- media (logos / photos) */

  async putImage(key: string, blob: Blob): Promise<string> {
    await this.db.put('media', { key, blob, type: blob.type, updatedAt: Date.now() });
    this.emit('media');
    return key;
  }
  async image(key: string | null | undefined): Promise<Blob | null> {
    if (!key) return null;
    return (await this.db.get('media', key))?.blob ?? null;
  }
  async deleteImage(key: string | null | undefined): Promise<void> {
    if (!key) return;
    await this.db.delete('media', key);
    this.emit('media');
  }

  /* ---------------------------------------------------------------- matches */

  async matches(): Promise<MatchRow[]> {
    return (await this.db.getAll('matches')).sort((a, b) => b.updatedAt - a.updatedAt);
  }
  match(id: string): Promise<MatchRow | undefined> {
    return this.db.get('matches', id);
  }

  async saveDraft(d: MatchDraft): Promise<void> {
    const now = Date.now();
    const old = await this.db.get('matches', d.id);
    await this.db.put('matches', { id: d.id, title: d.title.trim() || 'Untitled match', configJson: null, draftJson: draftToJson(d), status: 'DRAFT', resultText: null, createdAt: old?.createdAt ?? now, updatedAt: now });
    this.emit('matches');
  }

  async draft(id: string): Promise<MatchDraft | null> {
    const m = await this.db.get('matches', id);
    return m?.draftJson ? draftFromJson(m.draftJson) : null;
  }

  /**
   * Starts a new match from an earlier one: same teams, same playing XI, same rules, venue and officials, with a fresh id,
   * today's date and no toss or score. Nothing about teams or players has to be entered again. Players or teams that were
   * deleted since are left out and the wizard asks for them. Returns the id of the new draft.
   */
  async rematch(matchId: string): Promise<string> {
    const m = await this.db.get('matches', matchId);
    if (!m?.configJson) throw new Error('Only a match that was set up can be repeated');
    const c = decodeConfig(JSON.parse(m.configJson));
    const [a, b] = await Promise.all([this.db.get('teams', c.teamA.id), this.db.get('teams', c.teamB.id)]);
    const alive = async (teamId: string, ids: string[]) => {
      const have = new Set((await this.players(teamId)).map((p) => p.id));
      return ids.filter((id) => have.has(id));
    };
    const draft = newDraft({
      title: c.title, tournament: c.tournament, venue: c.venue,
      teamAId: a ? c.teamA.id : null, teamBId: b ? c.teamB.id : null,
      overs: c.rules.oversPerInnings, ballsPerOver: c.rules.ballsPerOver, inningsPerSide: c.rules.inningsPerSide,
      lastManStands: c.rules.lastManStands, maxOversPerBowler: c.rules.maxOversPerBowler, wideRuns: c.rules.wideRuns,
      noBallRuns: c.rules.noBallRuns, freeHit: c.rules.freeHitOnNoBall,
      xiA: a ? await alive(c.teamA.id, c.teamA.players.map((p) => p.id)) : [], xiB: b ? await alive(c.teamB.id, c.teamB.players.map((p) => p.id)) : [],
      umpires: c.umpires.join(', '), commentators: c.commentators.join(', '),
      scoreOnlyA: c.teamA.scoreOnly, scoreOnlyB: c.teamB.scoreOnly,
      scoreOnlyCountA: Math.max(2, Math.min(15, c.teamA.players.length || 11)), scoreOnlyCountB: Math.max(2, Math.min(15, c.teamB.players.length || 11)),
    });
    await this.saveDraft(draft);
    return draft.id;
  }

  /** Builds the immutable match configuration from a completed draft. */
  async buildConfig(d: MatchDraft): Promise<MatchConfig> {
    if (!d.teamAId) throw new Error('Choose team A');
    if (!d.teamBId) throw new Error('Choose team B');
    const a = await this.team(d.teamAId);
    if (!a) throw new Error('Team A not found');
    const b = await this.team(d.teamBId);
    if (!b) throw new Error('Team B not found');
    const sheet = (t: TeamRow, xi: string[], players: PlayerRow[], scoreOnly: boolean, count: number): TeamSheet => {
      if (scoreOnly || players.length === 0) {
        return teamSheet({
          id: t.id, name: t.name, shortName: t.shortName, primaryColor: t.primaryColor, secondaryColor: t.secondaryColor, logoPath: t.logoPath,
          players: scoreOnlyPlayers(t.id, count), scoreOnly: true,
        });
      }
      const chosen = xi.length === 0 ? players : xi.map((id) => players.find((p) => p.id === id)).filter((p): p is PlayerRow => !!p);
      if (chosen.length < 2) throw new Error(`${t.name} needs at least 2 players`);
      return teamSheet({
        id: t.id, name: t.name, shortName: t.shortName, primaryColor: t.primaryColor, secondaryColor: t.secondaryColor, logoPath: t.logoPath,
        players: chosen.map((p) => playerRef({
          id: p.id, name: p.name, shortName: p.name, jersey: p.jersey,
          role: (PLAYER_ROLES as string[]).includes(p.role) ? (p.role as PlayerRole) : 'BATTER',
          isCaptain: p.isCaptain, isWicketKeeper: p.isWicketKeeper,
        })),
      });
    };
    return new MatchConfig({
      id: d.id,
      title: d.title.trim() || `${a.name} vs ${b.name}`,
      tournament: d.tournament, venue: d.venue, dateMillis: d.dateMillis,
      teamA: sheet(a, d.xiA, await this.players(a.id), d.scoreOnlyA, d.scoreOnlyCountA), teamB: sheet(b, d.xiB, await this.players(b.id), d.scoreOnlyB, d.scoreOnlyCountB),
      rules: matchRules({
        oversPerInnings: d.overs, ballsPerOver: d.ballsPerOver, inningsPerSide: d.inningsPerSide, lastManStands: d.lastManStands,
        maxOversPerBowler: d.maxOversPerBowler, wideRuns: d.wideRuns, noBallRuns: d.noBallRuns, freeHitOnNoBall: d.freeHit,
      }),
      tossWinnerId: d.tossWinnerId, tossDecision: d.tossDecision,
      umpires: d.umpires.split(',').map((s) => s.trim()).filter(Boolean),
      commentators: d.commentators.split(',').map((s) => s.trim()).filter(Boolean),
    });
  }

  async createMatch(config: MatchConfig, events: readonly MatchEvent[] = []): Promise<void> {
    const now = Date.now();
    const tx = this.db.transaction(['matches', 'match_events', 'sync_receipts'], 'readwrite');
    const old = await tx.objectStore('matches').get(config.id);
    if (old) for (const key of await tx.objectStore('sync_receipts').index('matchId').getAllKeys(config.id)) await tx.objectStore('sync_receipts').delete(key);
    let status = 'NOT_STARTED';
    let result: string | null = null;
    if (events.length) {
      const s = new MatchEngine(config, events).state;
      status = s.status; result = s.result?.text ?? null;
    }
    await tx.objectStore('matches').put({ id: config.id, title: config.title, configJson: JSON.stringify(encodeConfig(config)), draftJson: null, status, resultText: result, createdAt: old?.createdAt ?? now, updatedAt: now });
    const es = tx.objectStore('match_events');
    for (const k of await es.index('matchId').getAllKeys(config.id)) await es.delete(k);
    for (let i = 0; i < events.length; i++) await es.put({ matchId: config.id, seq: i, eventId: events[i].id, json: JSON.stringify(encodeEvent(events[i])) });
    await tx.done;
    this.emit('matches', 'events');
  }

  /** Saves corrected match details for an existing match (events unchanged). */
  async updateMatchConfig(config: MatchConfig): Promise<void> {
    const m = await this.db.get('matches', config.id);
    if (!m) throw new Error('Match not found');
    await this.db.put('matches', { ...m, title: config.title, configJson: JSON.stringify(encodeConfig(config)), updatedAt: Date.now() });
    this.emit('matches');
  }

  async loadMatch(id: string): Promise<{ config: MatchConfig; events: MatchEvent[]; audit: AuditEntry[] } | null> {
    const m = await this.db.get('matches', id);
    if (!m?.configJson) return null;
    const config = decodeConfig(JSON.parse(m.configJson));
    const rows = (await this.db.getAllFromIndex('match_events', 'matchId', id)).sort((a, b) => a.seq - b.seq);
    const events = rows.map((r) => decodeEvent(JSON.parse(r.json)));
    const audit = (await this.db.getAllFromIndex('audit', 'matchId', id)).sort((a, b) => a.at - b.at).map(({ at, action, eventId, detail }) => ({ at, action, eventId, detail }));
    return { config, events, audit };
  }

  async eventIds(matchId: string): Promise<string[]> {
    return (await this.db.getAllFromIndex('match_events', 'matchId', matchId)).sort((a, b) => a.seq - b.seq).map((r) => r.eventId);
  }

  /**
   * Persists only the difference between what is stored and the engine's event list, plus new audit
   * entries and the match status — atomically, so a crash mid-write never leaves a half-saved ball.
   */
  async persistMatch(matchId: string, events: readonly MatchEvent[], storedIds: readonly string[], newAudit: readonly AuditEntry[], state: MatchState,
    receipt?: { commandId: string; status: 'APPLIED' | 'DUPLICATE' | 'REJECTED'; reason: string | null }, storedEvents?: readonly MatchEvent[]): Promise<void> {
    const tx = this.db.transaction(['matches', 'match_events', 'audit', 'sync_receipts'], 'readwrite');
    const es = tx.objectStore('match_events');
    let common = 0;
    // Same-ID corrections must be persisted too; comparing only IDs lost edited balls after refresh.
    const prior = storedEvents ? null : await es.index('matchId').getAll(matchId);
    const bySeq = prior ? new Map(prior.map((r) => [r.seq, r.json])) : null;
    while (common < storedIds.length && common < events.length && storedIds[common] === events[common].id) {
      const same = storedEvents
        ? storedEvents[common] === events[common] || JSON.stringify(encodeEvent(storedEvents[common])) === JSON.stringify(encodeEvent(events[common]))
        : bySeq!.get(common) === JSON.stringify(encodeEvent(events[common]));
      if (!same) break;
      common++;
    }
    for (let i = common; i < storedIds.length; i++) await es.delete([matchId, i]);
    for (let i = common; i < events.length; i++) await es.put({ matchId, seq: i, eventId: events[i].id, json: JSON.stringify(encodeEvent(events[i])) });
    for (const a of newAudit) await tx.objectStore('audit').add({ matchId, ...a });
    const m = await tx.objectStore('matches').get(matchId);
    if (m) await tx.objectStore('matches').put({ ...m, status: state.status, resultText: state.result?.text ?? null, updatedAt: Date.now() });
    if (receipt) await tx.objectStore('sync_receipts').put({ matchId, ...receipt });
    await tx.done;
    this.emit('matches', 'events');
  }

  async syncReceipt(matchId: string, commandId: string) { return this.db.get('sync_receipts', [matchId, commandId]); }

  async audit(matchId: string): Promise<AuditEntry[]> {
    return (await this.db.getAllFromIndex('audit', 'matchId', matchId)).sort((a, b) => a.at - b.at).map(({ at, action, eventId, detail }) => ({ at, action, eventId, detail }));
  }

  async deleteMatch(id: string): Promise<void> {
    const tx = this.db.transaction(['matches', 'match_events', 'audit', 'sync_receipts'], 'readwrite');
    for (const key of await tx.objectStore('sync_receipts').index('matchId').getAllKeys(id)) await tx.objectStore('sync_receipts').delete(key);
    for (const k of await tx.objectStore('match_events').index('matchId').getAllKeys(id)) await tx.objectStore('match_events').delete(k);
    for (const k of await tx.objectStore('audit').index('matchId').getAllKeys(id)) await tx.objectStore('audit').delete(k);
    await tx.objectStore('matches').delete(id);
    await tx.done;
    this.emit('matches', 'events');
  }

  /** Replays every recorded (non-draft) match; used for player statistics and history. */
  async allMatchStates(): Promise<MatchState[]> {
    const out: MatchState[] = [];
    for (const m of await this.matches()) {
      if (!m.configJson) continue;
      try {
        const l = await this.loadMatch(m.id);
        if (l) out.push(new MatchEngine(l.config, l.events).state);
      } catch { /* a corrupt match never breaks the statistics screen */ }
    }
    return out;
  }

  /* ---------------------------------------------------------------- match files (.pcmatch.json) */

  async exportMatchFile(id: string): Promise<string> {
    const l = await this.loadMatch(id);
    if (!l) throw new Error('Match not found');
    return encodeMatch(l.config, l.events);
  }

  /** Imports a `.pcmatch.json` file (Android or web). Replays it first so an invalid file is rejected. */
  async importMatchFile(text: string): Promise<string> {
    const { config, events } = decodeMatch(text);
    const engine = new MatchEngine(config);
    for (const e of events) {
      const r = engine.apply(e);
      if (r.kind === 'Rejected') throw new CodecError(`The match file contains an invalid entry: ${r.reason}`);
    }
    await this.createMatch(config, events);
    return config.id;
  }

  /* ---------------------------------------------------------------- recordings */

  async recordings(): Promise<Omit<RecordingRow, 'blob'>[]> {
    const all = await this.db.getAll('recordings');
    return all.sort((a, b) => b.createdAt - a.createdAt).map(({ blob: _b, ...r }) => r);
  }
  async saveRecording(r: RecordingRow): Promise<void> {
    await this.db.put('recordings', r);
    this.emit('recordings');
  }
  async recording(id: string): Promise<RecordingRow | undefined> {
    return this.db.get('recordings', id);
  }
  async deleteRecording(id: string): Promise<void> {
    await this.db.delete('recordings', id);
    this.emit('recordings');
  }

  /* ---------------------------------------------------------------- backup */

  /**
   * Full user-owned backup (teams, players, matches, events). Never includes stream keys.
   * Same format as the Android app ("pocket-cricket-backup" v1); team logos and player photos are
   * added under an optional "images" field that older readers ignore.
   */
  async exportBackup(includeImages = true): Promise<string> {
    const ts = await this.db.getAll('teams');
    const ps = await this.db.getAll('players');
    const ms = await this.matches();
    const evs = new Map<string, EventRow[]>();
    for (const m of ms) evs.set(m.id, (await this.db.getAllFromIndex('match_events', 'matchId', m.id)).sort((a, b) => a.seq - b.seq));
    const images: Record<string, { type: string; data: string }> = {};
    if (includeImages) {
      for (const k of [...ts.map((t) => t.logoPath), ...ps.map((p) => p.photoPath)]) {
        if (!k) continue;
        const row = await this.db.get('media', k);
        if (row) images[k] = { type: row.type, data: await blobToBase64(row.blob) };
      }
    }
    return JSON.stringify({
      format: 'pocket-cricket-backup', version: 1, exportedAt: Date.now(),
      teams: ts.map((t) => ({ id: t.id, name: t.name, shortName: t.shortName, primaryColor: t.primaryColor, secondaryColor: t.secondaryColor, createdAt: t.createdAt, logo: t.logoPath })),
      players: ps.map((p) => ({ id: p.id, teamId: p.teamId, name: p.name, jersey: p.jersey, role: p.role, battingStyle: p.battingStyle, bowlingStyle: p.bowlingStyle, captain: p.isCaptain, keeper: p.isWicketKeeper, order: p.orderIndex, photo: p.photoPath })),
      matches: ms.map((m) => ({ id: m.id, title: m.title, config: m.configJson, draft: m.draftJson, status: m.status, result: m.resultText, createdAt: m.createdAt, updatedAt: m.updatedAt, events: (evs.get(m.id) ?? []).map((e) => e.json) })),
      ...(includeImages ? { images } : {}),
    });
  }

  /** Merges a backup into the database (rows with the same id are replaced). Returns match count. Validates everything first. */
  async importBackup(text: string): Promise<number> {
    let o: Record<string, unknown>;
    try { o = JSON.parse(text); } catch { throw new Error('Not a Pocket Cricket backup file'); }
    if (!o || o.format !== 'pocket-cricket-backup') throw new Error('Not a Pocket Cricket backup file');
    const arr = (k: string) => (Array.isArray(o[k]) ? (o[k] as Record<string, unknown>[]) : []);
    const s = (v: unknown, what: string) => { if (typeof v !== 'string') throw new Error(`Backup is damaged (${what})`); return v; };
    const sN = (v: unknown) => (typeof v === 'string' ? v : null);
    const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
    const color = (v: unknown, d: number) => (n(v, d) >>> 0);
    const images = (o.images && typeof o.images === 'object' ? o.images : {}) as Record<string, { type?: unknown; data?: unknown }>;
    const imageKey = (k: unknown) => (typeof k === 'string' && images[k] && typeof images[k].data === 'string' ? k : null);

    const teams: TeamRow[] = arr('teams').map((t) => ({
      id: s(t.id, 'team id'), name: s(t.name, 'team name'), shortName: s(t.shortName, 'team short name'),
      primaryColor: color(t.primaryColor, 0xff1565c0), secondaryColor: color(t.secondaryColor, 0xffffffff), logoPath: imageKey(t.logo), createdAt: n(t.createdAt, 0),
    }));
    const players: PlayerRow[] = arr('players').map((p) => ({
      id: s(p.id, 'player id'), teamId: s(p.teamId, 'player team'), name: s(p.name, 'player name'), jersey: typeof p.jersey === 'number' ? Math.trunc(p.jersey) : null,
      role: sN(p.role) ?? 'BATTER', battingStyle: sN(p.battingStyle) ?? '', bowlingStyle: sN(p.bowlingStyle) ?? '', photoPath: imageKey(p.photo),
      isCaptain: p.captain === true, isWicketKeeper: p.keeper === true, orderIndex: n(p.order, 0),
    }));
    const matches = arr('matches').map((m) => {
      const id = s(m.id, 'match id');
      const config = sN(m.config);
      if (config) decodeConfig(JSON.parse(config)); // validate
      const events: EventRow[] = (Array.isArray(m.events) ? m.events : []).map((e, i) => {
        const json = s(e, 'event');
        const ev = decodeEvent(JSON.parse(json));
        return { matchId: id, seq: i, eventId: ev.id, json };
      });
      const row: MatchRow = { id, title: s(m.title, 'match title'), configJson: config, draftJson: sN(m.draft), status: s(m.status, 'match status'), resultText: sN(m.result), createdAt: n(m.createdAt, 0), updatedAt: n(m.updatedAt, 0) };
      return { row, events };
    });
    const decodedImages: { key: string; blob: Blob; type: string }[] = [];
    for (const [key, v] of Object.entries(images)) {
      if (typeof v?.data !== 'string') continue;
      const type = typeof v.type === 'string' ? v.type : 'image/png';
      if (!/^image\/(png|jpeg|webp|gif)$/.test(type)) continue;
      decodedImages.push({ key, type, blob: new Blob([base64ToBytes(v.data) as BlobPart], { type }) });
    }

    const tx = this.db.transaction(['teams', 'players', 'matches', 'match_events', 'media', 'sync_receipts'], 'readwrite');
    for (const t of teams) await tx.objectStore('teams').put(t);
    for (const p of players) await tx.objectStore('players').put(p);
    for (const img of decodedImages) await tx.objectStore('media').put({ ...img, updatedAt: Date.now() });
    for (const { row, events } of matches) {
      for (const key of await tx.objectStore('sync_receipts').index('matchId').getAllKeys(row.id)) await tx.objectStore('sync_receipts').delete(key);
      await tx.objectStore('matches').put(row);
      const es = tx.objectStore('match_events');
      for (const k of await es.index('matchId').getAllKeys(row.id)) await es.delete(k);
      for (const e of events) await es.put(e);
    }
    await tx.done;
    this.emit('teams', 'players', 'matches', 'events', 'media');
    return matches.length;
  }

  static newId(): string {
    return uuid();
  }
}

export async function blobToBase64(b: Blob): Promise<string> {
  const bytes = new Uint8Array(await b.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function base64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
