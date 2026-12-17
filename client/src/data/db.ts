/*
 * IndexedDB schema: the browser equivalent of the Android Room database (pocket_cricket.db, v1).
 * Table → object store mapping is 1:1 (see docs/SCHEMA.md). Extra stores hold what Android kept in
 * files or the Keystore: images (team logos / player photos), local recordings and encrypted secrets.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export interface TeamRow {
  id: string;
  name: string;
  shortName: string;
  /** ARGB colour, unsigned 32-bit (same numbers as Android). */
  primaryColor: number;
  secondaryColor: number;
  /** Key into the `media` store, or null. */
  logoPath: string | null;
  createdAt: number;
}

export interface PlayerRow {
  id: string;
  teamId: string;
  name: string;
  jersey: number | null;
  role: string;
  battingStyle: string;
  bowlingStyle: string;
  photoPath: string | null;
  isCaptain: boolean;
  isWicketKeeper: boolean;
  orderIndex: number;
}

export type MatchRowStatus = 'DRAFT' | 'NOT_STARTED' | 'IN_PROGRESS' | 'INNINGS_BREAK' | 'COMPLETED' | 'ABANDONED';

export interface MatchRow {
  id: string;
  title: string;
  /** Full MatchConfig JSON once the wizard is complete; null for drafts. */
  configJson: string | null;
  /** Wizard state JSON while the match is still a draft. */
  draftJson: string | null;
  status: string;
  resultText: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface EventRow { matchId: string; seq: number; eventId: string; json: string }
export interface AuditRow { rowId?: number; matchId: string; at: number; action: string; eventId: string; detail: string }
export interface MediaRow { key: string; blob: Blob; type: string; updatedAt: number }
export interface RecordingRow { id: string; name: string; matchId: string | null; createdAt: number; mimeType: string; size: number; durationMs: number; clean: boolean; blob: Blob }
export interface KvRow { key: string; value: unknown }
export interface SyncReceiptRow { matchId: string; commandId: string; status: 'APPLIED' | 'DUPLICATE' | 'REJECTED'; reason: string | null }

export interface PcbsDB extends DBSchema {
  sync_receipts: { key: [string, string]; value: SyncReceiptRow; indexes: { matchId: string } };
  teams: { key: string; value: TeamRow; indexes: { name: string } };
  players: { key: string; value: PlayerRow; indexes: { teamId: string } };
  matches: { key: string; value: MatchRow; indexes: { updatedAt: number } };
  match_events: { key: [string, number]; value: EventRow; indexes: { matchId: string } };
  audit: { key: number; value: AuditRow; indexes: { matchId: string } };
  media: { key: string; value: MediaRow };
  recordings: { key: string; value: RecordingRow; indexes: { createdAt: number } };
  /** Encrypted secrets and the non-extractable CryptoKey that protects them. */
  secure: { key: string; value: KvRow };
}

export const DB_NAME = 'pocket_cricket';
export const DB_VERSION = 2;

export type Db = IDBPDatabase<PcbsDB>;

export function openAppDb(name = DB_NAME): Promise<Db> {
  return openDB<PcbsDB>(name, DB_VERSION, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        db.createObjectStore('teams', { keyPath: 'id' }).createIndex('name', 'name');
        db.createObjectStore('players', { keyPath: 'id' }).createIndex('teamId', 'teamId');
        db.createObjectStore('matches', { keyPath: 'id' }).createIndex('updatedAt', 'updatedAt');
        db.createObjectStore('match_events', { keyPath: ['matchId', 'seq'] }).createIndex('matchId', 'matchId');
        db.createObjectStore('audit', { keyPath: 'rowId', autoIncrement: true }).createIndex('matchId', 'matchId');
        db.createObjectStore('media', { keyPath: 'key' });
        db.createObjectStore('recordings', { keyPath: 'id' }).createIndex('createdAt', 'createdAt');
        db.createObjectStore('secure', { keyPath: 'key' });
      }
      if (oldVersion < 2) db.createObjectStore('sync_receipts', { keyPath: ['matchId', 'commandId'] }).createIndex('matchId', 'matchId');
    },
    blocked() { /* another tab holds an older version open; it reloads on versionchange */ },
    blocking() { location.reload(); },
  });
}
