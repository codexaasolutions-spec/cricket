# Data storage, schema and migration

Match data is stored on the device in the browser's storage for the app's origin. Two-phone mode sends authenticated match updates through the gateway to the paired phone; it is not a hosted match database.

| Android | Web | Notes |
|---|---|---|
| Room database `pocket_cricket.db` v1 | IndexedDB database `pocket_cricket` v2 (`client/src/data/db.ts`) | Existing stores and JSON formats preserved; v2 adds atomic command receipts |
| SharedPreferences `app_settings` | `localStorage` keys `pcbs.stream`, `pcbs.app`, `pcbs.graphics`, `pcbs.looks` | Sanitised on load and synced between tabs |
| Keystore + encrypted SharedPreferences (`SecureStore`) | IndexedDB store `secure`: AES-256-GCM ciphertext, with a **non-extractable** WebCrypto key in the same store | The key bytes can never be read by script |
| Files dir (logos, photos) | IndexedDB store `media` (Blobs) | Keys `logo:<teamId>`, `photo:<playerId>` |
| Movies/… MP4 segments | IndexedDB store `recordings` (Blobs, 5-minute segments) | Downloadable from Clips → Recordings |

The app calls `navigator.storage.persist()` so the browser does not evict data under storage pressure.
Export backups regularly anyway, because uninstalling the browser or clearing site data deletes everything.

## Object stores

Version 2 adds `sync_receipts`, keyed by `[matchId, commandId]` and indexed by `matchId`. An accepted remote command's receipt and event changes commit in the same IndexedDB transaction before its ACK. Receipt keys include the pairing room. They are not secret-bearing and are cleared when replacing/deleting/restoring a match. The scorer's pending FIFO journal is AES-GCM encrypted in the existing `secure` store under `scorer_outbox:<room>:<deviceId>` and is excluded from backups. Existing v1 data is upgraded without deleting or re-encoding old matches. Deploy between broadcasts: all old tabs must close for the schema upgrade.

| Store | Key | Indexes | Value |
|---|---|---|---|
| `teams` | `id` | `name` | `{ id, name, shortName, primaryColor (ARGB int), secondaryColor, logoPath, createdAt }` |
| `players` | `id` | `teamId` | `{ id, teamId, name, jersey, role, battingStyle, bowlingStyle, photoPath, isCaptain, isWicketKeeper, orderIndex }` |
| `matches` | `id` | `updatedAt` | `{ id, title, configJson, draftJson, status, resultText, createdAt, updatedAt }`. `configJson` is null while the match is a draft. |
| `match_events` | `[matchId, seq]` | `matchId` | `{ matchId, seq, eventId, json }`. The ordered event log; the match state is always **replayed** from it. |
| `audit` | auto `rowId` | `matchId` | `{ matchId, at, action: add\|undo\|edit\|delete, eventId, detail }` |
| `media` | `key` | — | `{ key, blob, type, updatedAt }` |
| `recordings` | `id` | `createdAt` | `{ id, name, matchId, createdAt, mimeType, size, durationMs, clean, blob }` |
| `secure` | `key` | — | `{ key, value }`. Ciphertext (`iv` + data), plus the CryptoKey under `__key_v1`. |

## How a match survives a refresh or crash

**Event sourcing.** Every scoring action is an event (`Ball`, `StartInnings`, `NewBatter`, `NewBowler`,
`ChangeBowler`, `Penalty`, `BatterLeaves`, `ReviseTarget`, `EndInnings`, …). The engine validates an event before accepting it, and the state is a pure replay of
the event list. This is the same design and the same JSON encoding as the Android `MatchEngine`.

**Atomic writes.** After each change, `Repository.persistMatch` writes the difference in one IndexedDB
transaction:
- removed tail events are deleted;
- new events are appended;
- new audit entries are added;
- the match status is updated.

Either all of this is stored or none of it is.

**Reopening a match.** `loadMatch` reads the config and events and replays them. The smoke test checks this:
it scores, reloads the page, and verifies that the event count and the score are unchanged.

## Backup file (`pocket-cricket-backup` v1)

```json
{
  "format": "pocket-cricket-backup", "version": 1, "exportedAt": 1765290000000,
  "teams":   [{ "id", "name", "shortName", "primaryColor", "secondaryColor", "createdAt", "logo": "logo:<id>|null" }],
  "players": [{ "id", "teamId", "name", "jersey", "role", "battingStyle", "bowlingStyle", "captain", "keeper", "order", "photo": "photo:<id>|null" }],
  "matches": [{ "id", "title", "config": "<configJson>|null", "draft": "<draftJson>|null", "status", "result", "createdAt", "updatedAt", "events": ["<event json>", …] }],
  "images":  { "logo:<id>": { "type": "image/png", "data": "<base64>" } }
}
```

- The format is the Android app's backup format. The web app adds `logo`, `photo` and `images`, which older
  readers ignore.
- **Restoring:**
  - The whole file is parsed and **every match config and event is decoded before anything is written**.
    A damaged file changes nothing.
  - Rows with the same id are replaced and other data is kept (merge).
  - Image types are restricted to png, jpeg, webp and gif.
- **Never included:** stream keys, the gateway access code, pairing secrets and settings.

A single match can also be exported and imported as a `.pcmatch.json` file (match → Scorecard → Export, and
History → Import match file). On import the events are replayed to validate them.

## Moving from the Android app

1. Android app → **Settings → Backup** → save the JSON file and send it to the new device.
2. Web app → **Settings → Restore** → choose the file.
3. Re-enter the Facebook stream key in **Broadcast settings**. It is never part of a backup.
4. Android backups do not contain logos or photos. Add them again in **Teams** if you want them.

> The web importer was written from the Kotlin backup code and is tested with backups produced by the web
> exporter in the same format. It has **not** been tried with a file exported from a real Android device,
> because the Android app could not be built in this environment.

## Schema versioning

`openAppDb` opens version 1. A future version increases the number and adds an `upgrade` step in `db.ts`
(IndexedDB runs it once, atomically, before the app can use the database). Old backups stay importable
because the importer only reads the documented fields.
