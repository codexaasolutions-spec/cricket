// Score-only teams (no players entered) and editing a match after it started.
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  Ball, Ev, MatchConfig, MatchEngine, applyAutoEvents, autoStartChoices, decodeMatch, encodeMatch, isAutoEventId, matchRules,
  playerRef, scoreOnlyPlayers, teamSheet, type TeamSheet,
} from '../src/core/scoring';
import { BroadcastData, cardsFor } from '../src/core/overlay';
import { openAppDb } from '../src/data/db';
import { Repository } from '../src/data/repository';
import { draftFromJson, draftToJson, newDraft } from '../src/data/draft';

const named = (id: string) =>
  teamSheet({ id, name: `Team ${id}`, shortName: id.toUpperCase(), players: Array.from({ length: 11 }, (_, i) => playerRef({ id: `${id}${i + 1}`, name: `Named ${id}${i + 1}` })) });
const anon = (id: string, n = 11): TeamSheet => teamSheet({ id, name: `Team ${id}`, shortName: id.toUpperCase(), players: scoreOnlyPlayers(id, n), scoreOnly: true });
const cfgOf = (a: TeamSheet, b: TeamSheet, overs = 2) =>
  new MatchConfig({ id: 'm1', title: 'T', teamA: a, teamB: b, rules: matchRules({ oversPerInnings: overs }), tossWinnerId: 'a', tossDecision: 'BAT' });

let n = 0;
const nid = () => `u${n++}`;

function start(e: MatchEngine, bat: string) {
  const s = e.state;
  const c = autoStartChoices(s, bat, (st, ns, bw) => e.wouldAccept(Ev.startInnings('probe', 0, bat, st, ns, bw)) == null);
  expect(c.striker).not.toBeNull();
  const bowler = c.bowler ?? s.config.opponentOf(bat).players[0].id; // a named bowling side: the scorer's pick
  expect(e.apply(Ev.startInnings(nid(), 0, bat, c.striker!, c.nonStriker!, bowler)).kind).toBe('Applied');
}

describe('Score-only match', () => {
  it('runs to a result with only the scorer entering balls; automatic choices are only batter/bowler', () => {
    const e = new MatchEngine(cfgOf(anon('a'), anon('b')));
    start(e, 'a');
    const script = [Ball.runs(4), Ball.wicket('BOWLED'), Ball.runs(1), Ball.dot(), Ball.runs(6), Ball.wicket('LBW')];
    let i = 0;
    let guard = 0;
    while (e.state.status !== 'COMPLETED' && guard++ < 200) {
      applyAutoEvents(e);
      const p = e.state.pending;
      if (p === 'START_INNINGS') { start(e, 'b'); continue; }
      expect(p).toBe('NONE');
      expect(e.apply(Ev.ball(nid(), 0, script[i++ % script.length])).kind).toBe('Applied');
    }
    expect(e.state.status).toBe('COMPLETED');
    expect(e.state.result).not.toBeNull();
    // Every automatic event is a selection, never a ball.
    const autos = e.getEvents().filter((x) => isAutoEventId(x.id));
    expect(autos.length).toBeGreaterThan(0);
    for (const a of autos) expect(['NewBatter', 'ChangeBowler']).toContain(a.type);
    // Runs only come from the scorer's balls.
    const inn = e.state.innings[0];
    expect(inn.runs).toBeGreaterThan(0);
  });

  it('undo removes the scorer event together with the automatic choice after it', () => {
    const e = new MatchEngine(cfgOf(anon('a'), anon('b')));
    start(e, 'a');
    e.apply(Ev.ball(nid(), 0, Ball.runs(2)));
    e.apply(Ev.ball(nid(), 0, Ball.wicket('BOWLED')));
    expect(applyAutoEvents(e)).toBe(1);
    expect(e.state.current!.wickets).toBe(1);
    expect(e.lastUserEvent()!.type).toBe('Ball');
    const undone = e.undo();
    expect(undone!.type).toBe('Ball');
    expect(e.state.current!.wickets).toBe(0);
    expect(e.state.current!.runs).toBe(2);
    expect(e.state.pending).toBe('NONE');
  });

  it('a named team against a score-only team: only the named side needs choices', () => {
    const e = new MatchEngine(cfgOf(named('a'), anon('b')));
    const c = autoStartChoices(e.state, 'a', () => true);
    expect(c.striker).toBeNull(); // named batting side: scorer chooses
    expect(c.bowler).toBe('b~p1');
    e.apply(Ev.startInnings(nid(), 0, 'a', 'a1', 'a2', c.bowler!));
    for (let k = 0; k < 6; k++) e.apply(Ev.ball(nid(), 0, Ball.dot()));
    expect(applyAutoEvents(e)).toBe(1); // bowler change for the anonymous side
    expect(e.state.current!.bowlerId).not.toBe('b~p1');
    e.apply(Ev.ball(nid(), 0, Ball.wicket('BOWLED')));
    expect(applyAutoEvents(e)).toBe(0); // named side picks its own batter
    expect(e.state.pending).toBe('SELECT_BATTER');
  });

  it('overlay hides player lines for score-only sides and keeps team score', () => {
    const e = new MatchEngine(cfgOf(anon('a'), named('b')));
    start(e, 'a');
    e.apply(Ev.ball(nid(), 0, Ball.runs(4)));
    const d = BroadcastData.from(e.state);
    expect(d.battersHidden).toBe(true);
    expect(d.bowlerHidden).toBe(false);
    expect(d.striker).toBeNull();
    expect(d.bowler).not.toBeNull();
    expect(d.scoreText).toBe('4-0');
    expect(d.playingXiA).toEqual([]);
    expect(cardsFor(e.state.config)).not.toContain('PLAYING_XI_A');
    expect(cardsFor(e.state.config)).toContain('PLAYING_XI_B');
  });

  it('codec keeps the score-only flag', () => {
    const e = new MatchEngine(cfgOf(anon('a', 7), named('b')));
    start(e, 'a');
    const back = decodeMatch(encodeMatch(e.state.config, e.getEvents()));
    expect(back.config.teamA.scoreOnly).toBe(true);
    expect(back.config.teamB.scoreOnly).toBe(false);
    expect(back.config.teamA.players).toHaveLength(7);
  });
});

describe('Editing a started match', () => {
  it('names, colours and officials can change; ids and rules cannot', () => {
    const e = new MatchEngine(cfgOf(named('a'), anon('b')));
    e.apply(Ev.startInnings(nid(), 0, 'a', 'a1', 'a2', 'b~p1'));
    e.apply(Ev.ball(nid(), 0, Ball.runs(3)));
    const c = e.config;
    const renamed = new MatchConfig({
      ...c, title: 'Final', umpires: ['X'], commentators: [],
      teamA: { ...c.teamA, name: 'Lions', primaryColor: 0xffc62828, players: c.teamA.players.map((p, i) => (i === 0 ? { ...p, name: 'Ali' } : p)) },
    });
    const e2 = e.withConfig(renamed);
    expect(e2.state.current!.runs).toBe(3);
    expect(e2.config.teamA.name).toBe('Lions');
    expect(e2.config.player('a1')!.name).toBe('Ali');
    expect(() => e.withConfig(new MatchConfig({ ...c, teamA: { ...c.teamA, players: c.teamA.players.slice(1) } }))).toThrow();
    expect(() => e.withConfig(new MatchConfig({ ...c, rules: matchRules({ oversPerInnings: 5 }) }))).toThrow();
    expect(() => e.withConfig(new MatchConfig({ ...c, teamB: { ...c.teamB, scoreOnly: false } }))).toThrow();
  });
});

describe('Score-only setup', () => {
  it('a team with no players becomes a score-only sheet; drafts keep the options', async () => {
    const r = new Repository(await openAppDb(`so_${Date.now()}`));
    const row = (id: string) => ({ id, name: `Team ${id}`, shortName: id.toUpperCase(), primaryColor: 0xff1565c0, secondaryColor: 0xffffffff, logoPath: null, createdAt: 1 });
    await r.saveTeam(row('a'), []);
    await r.saveTeam(row('b'), Array.from({ length: 4 }, (_, i) => ({
      id: `b${i}`, teamId: 'b', name: `P${i}`, jersey: i + 1, role: 'BATTER', battingStyle: '', bowlingStyle: '', photoPath: null, isCaptain: false, isWicketKeeper: false, orderIndex: i,
    })));
    const d = { ...newDraft({ teamAId: 'a', teamBId: 'b', overs: 3, tossWinnerId: 'a', tossDecision: 'BAT' }), scoreOnlyCountA: 8 };
    const cfg = await r.buildConfig(d);
    expect(cfg.teamA.scoreOnly).toBe(true);
    expect(cfg.teamA.players).toHaveLength(8);
    expect(cfg.teamB.scoreOnly).toBe(false);
    const forced = await r.buildConfig({ ...d, scoreOnlyB: true, scoreOnlyCountB: 6 });
    expect(forced.teamB.scoreOnly).toBe(true);
    expect(forced.teamB.players).toHaveLength(6);
    const back = draftFromJson(draftToJson({ ...d, scoreOnlyB: true, scoreOnlyCountB: 6 }));
    expect(back.scoreOnlyB).toBe(true);
    expect(back.scoreOnlyCountA).toBe(8);
    expect(back.scoreOnlyCountB).toBe(6);
  });
});
