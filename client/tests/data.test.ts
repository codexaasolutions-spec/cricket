// Data layer (IndexedDB repository, backup, drafts, secure store, settings), exports and i18n —
// run against fake-indexeddb, the same idb code the browser runs.
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { openAppDb } from '../src/data/db';
import { Repository } from '../src/data/repository';
import { SecureStore } from '../src/data/secure';
import { AppSettings, streamBitrate, streamFps, streamWidth, type KeyValueStorage } from '../src/data/settings';
import { draftFromJson, draftToJson, newDraft } from '../src/data/draft';
import { pdfFromJpegs, safeFileName, scorecardLines } from '../src/export/exporter';
import { format, translate, translator } from '../src/i18n';
import { wt, webStrings } from '../src/i18n/web';
import { en, ur } from '../src/i18n/strings';
import { Ball, Ev, MatchEngine, DemoMatch, Scorecard } from '../src/core/scoring';
import { graphicsSettings } from '../src/core/overlay';

let dbn = 0;
async function repo() {
  const db = await openAppDb(`test_${++dbn}_${Date.now()}`);
  return { db, repo: new Repository(db) };
}

const player = (id: string, teamId: string, i: number) => ({
  id, teamId, name: `Player ${id}`, jersey: i + 1, role: 'BATTER', battingStyle: '', bowlingStyle: '', photoPath: null, isCaptain: i === 0, isWicketKeeper: i === 1, orderIndex: i,
});
const teamRow = (id: string) => ({ id, name: `Team ${id}`, shortName: id.toUpperCase(), primaryColor: 0xff1565c0, secondaryColor: 0xffffffff, logoPath: null, createdAt: 1 });

async function seedTeams(r: Repository) {
  await r.saveTeam(teamRow('a'), Array.from({ length: 11 }, (_, i) => player(`a${i}`, 'a', i)));
  await r.saveTeam(teamRow('b'), Array.from({ length: 11 }, (_, i) => player(`b${i}`, 'b', i)));
}

describe('Repository', () => {
  it('teams: save, reorder, remove players, cascade delete', async () => {
    const { repo: r } = await repo();
    await seedTeams(r);
    expect((await r.teams()).map((t) => t.id).sort()).toEqual(['a', 'b']);
    expect(await r.players('a')).toHaveLength(11);
    await r.saveTeam(teamRow('a'), Array.from({ length: 5 }, (_, i) => player(`a${i}`, 'a', i)));
    expect(await r.players('a')).toHaveLength(5);
    await r.putImage('logo:a', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }));
    await r.saveTeam({ ...teamRow('a'), logoPath: 'logo:a' }, await r.players('a'));
    expect(await r.image('logo:a')).not.toBeNull();
    await r.deleteTeam('a');
    expect(await r.team('a')).toBeUndefined();
    expect(await r.players('a')).toHaveLength(0);
    expect(await r.image('logo:a')).toBeNull();
  });

  it('rematch: same teams, XI and rules with a fresh match; deleted players/teams are not carried over', async () => {
    const { repo: r } = await repo();
    await seedTeams(r);
    const d = newDraft({ title: 'Final', venue: 'Lahore', tournament: 'Cup', teamAId: 'a', teamBId: 'b', overs: 8, tossWinnerId: 'a', tossDecision: 'BAT', umpires: 'X, Y',
      xiA: Array.from({ length: 11 }, (_, i) => `a${i}`), xiB: Array.from({ length: 11 }, (_, i) => `b${i}`), wideRuns: 2 });
    await r.saveDraft(d);
    await r.createMatch(await r.buildConfig(d));
    await r.upsertPlayer({ ...player('a3', 'a', 3) }); // unchanged player stays
    await r.deletePlayer('a10');
    const id = await r.rematch(d.id);
    expect(id).not.toBe(d.id);
    const n = (await r.draft(id))!;
    expect(n.teamAId).toBe('a'); expect(n.teamBId).toBe('b');
    expect(n.overs).toBe(8); expect(n.wideRuns).toBe(2); expect(n.venue).toBe('Lahore'); expect(n.umpires).toBe('X, Y');
    expect(n.xiA).toHaveLength(10); expect(n.xiA).not.toContain('a10'); expect(n.xiB).toHaveLength(11);
    expect(n.tossWinnerId).toBeNull(); expect(n.tossDecision).toBeNull(); // toss is decided again
    await r.deleteTeam('b');
    const n2 = (await r.draft(await r.rematch(d.id)))!;
    expect(n2.teamBId).toBeNull(); expect(n2.xiB).toEqual([]);
    await expect(r.rematch(id)).rejects.toThrow(); // an unfinished draft cannot be repeated
  });

  it('draft → config → match; events persist diff-based and survive reload (refresh recovery)', async () => {
    const { db, repo: r } = await repo();
    await seedTeams(r);
    const d = newDraft({ title: 'Final', teamAId: 'a', teamBId: 'b', overs: 5, tossWinnerId: 'a', tossDecision: 'BAT' });
    await r.saveDraft(d);
    expect((await r.draft(d.id))?.title).toBe('Final');
    const cfg = await r.buildConfig(d);
    await r.createMatch(cfg);
    const e = new MatchEngine(cfg, []);
    const now = Date.now();
    expect(e.apply(Ev.startInnings(MatchEngine.newId(), now, 'a', 'a0', 'a1', 'b10')).kind).toBe('Applied');
    for (const runs of [1, 4, 0, 6]) expect(e.apply(Ev.ball(MatchEngine.newId(), now, Ball.runs(runs))).kind).toBe('Applied');
    await r.persistMatch(cfg.id, e.getEvents(), [], e.audit(), e.state);
    // Undo the last ball, persist again: the store must match exactly.
    e.undo();
    await r.persistMatch(cfg.id, e.getEvents(), await r.eventIds(cfg.id), [], e.state);
    // "Refresh": a fresh repository over the same database.
    const r2 = new Repository(db);
    const loaded = await r2.loadMatch(cfg.id);
    expect(loaded).not.toBeNull();
    const e2 = new MatchEngine(loaded!.config, loaded!.events);
    expect(e2.state.innings[0].runs).toBe(5);
    expect(e2.getEvents().map((x) => x.id)).toEqual(e.getEvents().map((x) => x.id));
    expect((await r2.match(cfg.id))?.status).toBe(e.state.status);
  });

  it('match file export/import validates and replays', async () => {
    const { repo: r } = await repo();
    const demo = DemoMatch.play(3);
    await r.createMatch(demo.config, demo.getEvents());
    const file = await r.exportMatchFile(demo.config.id);
    const { repo: r2 } = await repo();
    const id = await r2.importMatchFile(file);
    const l = await r2.loadMatch(id);
    expect(new MatchEngine(l!.config, l!.events).state.result?.text).toBe(demo.state.result?.text);
    await expect(r2.importMatchFile('{"nope":1}')).rejects.toThrow();
  });

  it('backup round trip (Android format + images) and rejects damaged backups without writing', async () => {
    const { repo: r } = await repo();
    await seedTeams(r);
    await r.putImage('logo:b', new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }));
    await r.saveTeam({ ...teamRow('b'), logoPath: 'logo:b' }, await r.players('b'));
    const demo = DemoMatch.play(5);
    await r.createMatch(demo.config, demo.getEvents());
    const json = await r.exportBackup(true);
    const o = JSON.parse(json);
    expect(o.format).toBe('pocket-cricket-backup');
    expect(o.version).toBe(1);
    expect(json).not.toMatch(/stream_?key/i);

    const { repo: r2 } = await repo();
    expect(await r2.importBackup(json)).toBe(1);
    expect(await r2.players('a')).toHaveLength(11);
    const img = await r2.image('logo:b');
    expect(new Uint8Array(await img!.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71]));
    const l = await r2.loadMatch(demo.config.id);
    expect(new MatchEngine(l!.config, l!.events).state.result?.text).toBe(demo.state.result?.text);

    const { repo: r3 } = await repo();
    const damaged = JSON.parse(json);
    damaged.matches[0].events[3] = '{"broken":true}';
    await expect(r3.importBackup(JSON.stringify(damaged))).rejects.toThrow();
    expect(await r3.teams()).toHaveLength(0);
    await expect(r3.importBackup('not json')).rejects.toThrow('Not a Pocket Cricket backup file');
  });

  it('recordings are stored and listed without their blobs', async () => {
    const { repo: r } = await repo();
    await r.saveRecording({ id: 'r1', name: 'x.webm', matchId: null, createdAt: 1, mimeType: 'video/webm', size: 3, durationMs: 1000, clean: false, blob: new Blob([new Uint8Array(3)]) });
    const list = await r.recordings();
    expect(list).toHaveLength(1);
    expect('blob' in list[0]).toBe(false);
    await r.deleteRecording('r1');
    expect(await r.recordings()).toHaveLength(0);
  });
});

describe('Draft JSON', () => {
  it('round trips every field', () => {
    const d = newDraft({ title: 'T', teamAId: 'a', xiA: ['1', '2'], maxOversPerBowler: null, tossDecision: 'BOWL', umpires: 'U1, U2' });
    expect(draftFromJson(draftToJson(d))).toEqual(d);
  });
});

describe('SecureStore', () => {
  it('encrypts at rest with a non-extractable key', async () => {
    const { db } = await repo();
    const s = new SecureStore(db);
    await s.put(SecureStore.STREAM_KEY, 'FB-123-456-secret');
    expect(await s.get(SecureStore.STREAM_KEY)).toBe('FB-123-456-secret');
    expect(await s.has(SecureStore.STREAM_KEY)).toBe(true);
    const raw = await db.get('secure', SecureStore.STREAM_KEY);
    expect(JSON.stringify(raw)).not.toContain('secret');
    const keyRow = await db.get('secure', '__key_v1');
    expect((keyRow!.value as CryptoKey).extractable).toBe(false);
    await expect(crypto.subtle.exportKey('raw', keyRow!.value as CryptoKey)).rejects.toThrow();
    // A new instance (page reload) still decrypts.
    expect(await new SecureStore(db).get(SecureStore.STREAM_KEY)).toBe('FB-123-456-secret');
    await s.put(SecureStore.STREAM_KEY, null);
    expect(await s.get(SecureStore.STREAM_KEY)).toBeNull();
  });
});

describe('AppSettings', () => {
  const mem = (): KeyValueStorage & { m: Map<string, string> } => {
    const m = new Map<string, string>();
    return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
  };
  it('persists, sanitizes garbage and clamps derived values', () => {
    const st = mem();
    const a = new AppSettings(st);
    a.updateStream((s) => ({ ...s, preset: 'HIGH_1080', orientation: 'PORTRAIT', customFps: 60, customBitrate: 50_000_000 }));
    const b = new AppSettings(st);
    expect(b.stream.value.preset).toBe('HIGH_1080');
    expect(streamWidth(b.stream.value)).toBe(1080);
    expect(streamFps(b.stream.value)).toBe(30);
    expect(streamBitrate(b.stream.value)).toBe(8_000_000);
    st.setItem('pcbs.stream', JSON.stringify({ preset: 'EVIL', orientation: 42, serverUrl: 7 }));
    st.setItem('pcbs.app', '{not json');
    const c = new AppSettings(st);
    expect(c.stream.value.preset).toBe('STANDARD_720');
    expect(c.stream.value.orientation).toBe('LANDSCAPE');
    expect(c.app.value.onboardingDone).toBe(false);
    for (const [k, v] of st.m) expect(`${k}=${v}`).not.toMatch(/FB-\d/);
  });
  it('saves looks and graphics', () => {
    const st = mem();
    const a = new AppSettings(st);
    a.updateGraphics(graphicsSettings({ themeId: 'NIGHT_CRICKET', scale: 1.2 }));
    a.saveLook('night', a.graphics.value);
    const b = new AppSettings(st);
    expect(b.graphics.value.scale).toBe(1.2);
    expect(Object.keys(b.looks.value)).toEqual(['night']);
    b.deleteLook('night');
    expect(new AppSettings(st).looks.value).toEqual({});
  });
});

describe('Exports', () => {
  it('scorecard lines come only from recorded data', () => {
    const e = DemoMatch.play(11);
    const lines = scorecardLines(Scorecard.from(e.state));
    expect(lines[0][0]).toContain(e.config.title);
    expect(lines.some(([t]) => t.includes(e.state.result!.text))).toBe(true);
  });
  it('PDF container is well-formed', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const pdf = new TextDecoder('latin1').decode(pdfFromJpegs([jpeg, jpeg], 100, 140, 595, 842));
    expect(pdf.startsWith('%PDF-1.')).toBe(true);
    expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(2);
    const xref = Number(/startxref\s+(\d+)/.exec(pdf)![1]);
    expect(pdf.slice(xref, xref + 4)).toBe('xref');
  });
  it('safe file names', () => {
    expect(safeFileName('A/B: final?*')).not.toMatch(/[\\/:*?"<>|]/);
  });
});

describe('i18n', () => {
  it('Java-style formatting', () => {
    expect(format('%1$d runs from %2$d balls', [42, 30])).toBe('42 runs from 30 balls');
    expect(format('%1$.1f%%', [3.14159])).toBe('3.1%');
    expect(format('%s and %s', ['a', 'b'])).toBe('a and b');
  });
  it('Urdu falls back to English for missing keys, and web strings follow the language', () => {
    expect(Object.keys(ur).length).toBeGreaterThan(400);
    const key = Object.keys(en)[0] as keyof typeof en;
    expect(translate('ur', key)).toBe(ur[key] ?? en[key]);
    expect(wt(translator('ur'), 'download')).toBe(webStrings.ur.download);
    expect(wt(translator('en'), 'pair_manual_web', 'ROOM1234', 'ABCDEFGHJK')).toBe('Manual: room ROOM1234  code ABCDEFGHJK');
    for (const k of Object.keys(webStrings.en)) expect(webStrings.ur[k as keyof typeof webStrings.ur], k).toBeTruthy();
  });
});
