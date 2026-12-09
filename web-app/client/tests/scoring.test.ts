// Port of the original Kotlin ScoringEngineTest.kt — same scenarios, same expectations.
import { describe, expect, it } from 'vitest';
import {
  Ball, CareerStats, MatchConfig, MatchEngine, Scorecard, ballInput, decodeMatch, encodeMatch, Ev, matchRules,
  playerRef, teamSheet, type BallInput, type MatchEvent, type MatchRules, type MatchState,
} from '../src/core/scoring';

const team = (id: string, n = 11) =>
  teamSheet({ id, name: `Team ${id}`, shortName: id.toUpperCase(), players: Array.from({ length: n }, (_, i) => playerRef({ id: `${id}${i + 1}`, name: `Player ${id}${i + 1}` })) });

const config = (overs = 2, a = 11, b = 11, rules?: MatchRules) =>
  new MatchConfig({ id: 'm1', title: 'Test match', teamA: team('a', a), teamB: team('b', b), rules: rules ?? matchRules({ oversPerInnings: overs }), tossWinnerId: 'a', tossDecision: 'BAT' });

let seq = 0;
const id = () => `e${seq++}`;

class T {
  constructor(readonly e: MatchEngine) {}
  ok(ev: MatchEvent): MatchState {
    const r = this.e.apply(ev);
    if (r.kind !== 'Applied') throw new Error(`Expected applied but was ${JSON.stringify(r.kind === 'Rejected' ? r.reason : r.kind)}`);
    return r.state;
  }
  rejected(ev: MatchEvent): string {
    const r = this.e.apply(ev);
    if (r.kind !== 'Rejected') throw new Error(`Expected rejection but was ${r.kind}`);
    return r.reason;
  }
  ball(i: BallInput) { return this.ok(Ev.ball(id(), 0, i)); }
  start(bat = 'a', bowl = 'b', superOver = false, s = `${bat}1`, ns = `${bat}2`, bw = `${bowl}1`) {
    return this.ok(Ev.startInnings(id(), 0, bat, s, ns, bw, superOver));
  }
  bowler(p: string) { return this.ok(Ev.changeBowler(id(), 0, p)); }
  batter(p: string) { return this.ok(Ev.newBatter(id(), 0, p)); }
  dots(n: number) { for (let i = 0; i < n; i++) this.ball(Ball.dot()); }
  get state() { return this.e.state; }
}
const mk = (cfg = config()) => new T(new MatchEngine(cfg));

describe('ScoringEngine', () => {
  it('five-wicket milestone fires only on the fifth bowler-credited wicket and replays after undo', () => {
    const e = mk(config(20));
    e.start();
    for (let i = 0; i < 5; i++) {
      const s = e.ball(Ball.wicket('BOWLED'));
      expect(s.lastHighlights.some((h) => h.type === 'FIVE_WICKETS')).toBe(i === 4);
      if (i < 4) e.batter(`a${i + 3}`);
    }
    e.e.undo();
    expect(e.state.current!.bowlers.get('b1')!.wickets).toBe(4);
    expect(e.ball(Ball.wicket('BOWLED')).lastHighlights.some((h) => h.type === 'FIVE_WICKETS')).toBe(true);
  });
  it('singles rotate strike and runs accumulate', () => {
    const e = mk();
    e.start();
    let s = e.ball(Ball.runs(1));
    const inn = s.current!;
    expect(inn.runs).toBe(1);
    expect(inn.strikerId).toBe('a2');
    expect(inn.batters.get('a1')!.runs).toBe(1);
    expect(inn.batters.get('a1')!.balls).toBe(1);
    s = e.ball(Ball.runs(2));
    expect(s.current!.strikerId).toBe('a2');
    s = e.ball(Ball.runs(3));
    expect(s.current!.strikerId).toBe('a1');
    expect(s.current!.runs).toBe(6);
    expect(s.current!.oversText).toBe('0.3');
  });

  it('boundaries counted and do not rotate', () => {
    const e = mk();
    e.start();
    e.ball(Ball.runs(4));
    const s = e.ball(Ball.runs(6));
    const b = s.current!.batters.get('a1')!;
    expect([b.runs, b.fours, b.sixes]).toEqual([10, 1, 1]);
    expect(s.current!.strikerId).toBe('a1');
    expect(s.lastHighlights[0].type).toBe('SIX');
    expect(s.current!.bowlers.get('b1')!.sixesConceded).toBe(1);
  });

  it('over completion swaps strike and needs new bowler', () => {
    const e = mk();
    e.start();
    e.dots(5);
    const s = e.ball(Ball.runs(1));
    expect(s.current!.oversText).toBe('1.0');
    expect(s.current!.strikerId).toBe('a1');
    expect(s.pending).toBe('SELECT_BOWLER');
    expect(s.lastHighlights.some((h) => h.type === 'END_OF_OVER')).toBe(true);
    expect(e.rejected(Ev.ball(id(), 0, Ball.dot()))).toContain('bowler');
    expect(e.rejected(Ev.changeBowler(id(), 0, 'b1'))).toContain('consecutive');
    expect(e.rejected(Ev.changeBowler(id(), 0, 'a5'))).toContain('Team b');
    e.bowler('b2');
    expect(e.state.pending).toBe('NONE');
  });

  it('maiden over is recorded', () => {
    const e = mk();
    e.start(); e.dots(6);
    const b = e.state.current!.bowlers.get('b1')!;
    expect(b.maidens).toBe(1);
    expect(b.oversText(6)).toBe('1');
    expect(e.state.current!.overs[0].maiden).toBe(true);
  });

  it('wide is illegal, charged to bowler and not a ball faced', () => {
    const e = mk();
    e.start();
    let s = e.ball(Ball.wide());
    let inn = s.current!;
    expect([inn.runs, inn.legalBalls, inn.extras.wides]).toEqual([1, 0, 1]);
    expect(inn.batters.get('a1')!.balls).toBe(0);
    expect(inn.bowlers.get('b1')!.runsConceded).toBe(1);
    expect(inn.bowlers.get('b1')!.wides).toBe(1);
    s = e.ball(Ball.wide(1));
    inn = s.current!;
    expect([inn.runs, inn.extras.wides, inn.strikerId]).toEqual([3, 3, 'a2']);
    s = e.ball(Ball.wide(4));
    expect(s.current!.runs).toBe(8);
    expect(s.current!.strikerId).toBe('a2');
    expect(s.current!.balls[s.current!.balls.length - 1].label).toBe('5Wd');
    e.dots(6);
    expect(e.state.current!.oversText).toBe('1.0');
    expect(e.state.current!.overs[0].balls.length).toBe(9);
  });

  it('no ball gives free hit and restricts dismissals', () => {
    const e = mk();
    e.start();
    let s = e.ball(Ball.noBall(4));
    let inn = s.current!;
    expect([inn.runs, inn.legalBalls, inn.extras.noBalls]).toEqual([5, 0, 1]);
    expect(inn.batters.get('a1')!.runs).toBe(4);
    expect(inn.batters.get('a1')!.balls).toBe(1);
    expect(inn.bowlers.get('b1')!.runsConceded).toBe(5);
    expect(inn.freeHitNext).toBe(true);
    expect(s.lastHighlights.some((h) => h.type === 'FREE_HIT')).toBe(true);
    expect(e.rejected(Ev.ball(id(), 0, Ball.wicket('CAUGHT', 'b3')))).toContain('free hit');
    s = e.ball(Ball.wide());
    expect(s.current!.freeHitNext).toBe(true);
    s = e.ball(ballInput({ runs: 0, wicket: { kind: 'RUN_OUT', playerOutId: 'a1', fielderId: 'b4' } }));
    inn = s.current!;
    expect(inn.wickets).toBe(1);
    expect(inn.freeHitNext).toBe(false);
    expect(inn.bowlers.get('b1')!.wickets).toBe(0);
    expect(inn.batters.get('a1')!.dismissal!.describe(e.e.config)).toBe('run out (Player b4)');
  });

  it('no ball byes go to extras, not batter', () => {
    const e = mk();
    e.start();
    const s = e.ball(ballInput({ extra: 'NO_BALL', runs: 2, noBallKind: 'LEG_BYE' }));
    const inn = s.current!;
    expect([inn.runs, inn.batters.get('a1')!.runs, inn.extras.legByes]).toEqual([3, 0, 2]);
    expect(inn.bowlers.get('b1')!.runsConceded).toBe(1);
    expect(inn.balls[inn.balls.length - 1].label).toBe('Nb+2lb');
  });

  it('byes and leg byes are legal and not charged to bowler', () => {
    const e = mk();
    e.start();
    e.ball(Ball.bye(1));
    const s = e.ball(Ball.legBye(4));
    const inn = s.current!;
    expect([inn.runs, inn.legalBalls, inn.extras.byes, inn.extras.legByes]).toEqual([5, 2, 1, 4]);
    expect(inn.bowlers.get('b1')!.runsConceded).toBe(0);
    expect(inn.batters.get('a1')!.balls).toBe(1);
    expect(inn.batters.get('a2')!.balls).toBe(1);
    expect(inn.strikerId).toBe('a2');
    e.rejected(Ev.ball(id(), 0, ballInput({ extra: 'BYE', runs: 0 })));
  });

  it('caught dismissal: new batter takes strike', () => {
    const e = mk();
    e.start();
    e.ball(Ball.runs(1));
    let s = e.ball(Ball.wicket('CAUGHT', 'b7'));
    expect(s.pending).toBe('SELECT_BATTER');
    const inn = s.current!;
    expect(inn.wickets).toBe(1);
    expect(inn.strikerId).toBeNull();
    expect(inn.nonStrikerId).toBe('a1');
    expect(inn.bowlers.get('b1')!.wickets).toBe(1);
    expect(inn.batters.get('a2')!.dismissal!.describe(e.e.config)).toBe('c Player b7 b Player b1');
    expect(inn.fallOfWickets.length).toBe(1);
    expect(inn.fallOfWickets[0].score).toBe(1);
    expect(e.rejected(Ev.newBatter(id(), 0, 'a2'))).toContain('already batted');
    s = e.batter('a3');
    expect(s.current!.strikerId).toBe('a3');
    expect(s.current!.partnerships.length).toBe(2);
    expect(s.pending).toBe('NONE');
  });

  it('wicket on last ball of over: new batter at non-striker end', () => {
    const e = mk();
    e.start(); e.dots(5);
    const s = e.ball(Ball.wicket('BOWLED'));
    expect(s.current!.strikerId).toBe('a2');
    expect(s.current!.nonStrikerId).toBeNull();
    e.batter('a3');
    expect(e.state.current!.nonStrikerId).toBe('a3');
  });

  it('run out of non-striker after completed run', () => {
    const e = mk();
    e.start();
    const s = e.ball(ballInput({ runs: 1, wicket: { kind: 'RUN_OUT', playerOutId: 'a1', fielderId: 'b2' } }));
    const inn = s.current!;
    expect(inn.runs).toBe(1);
    expect(inn.batters.get('a1')!.runs).toBe(1);
    expect(inn.strikerId).toBe('a2');
    expect(inn.nonStrikerId).toBeNull();
  });

  it('illegal dismissals rejected', () => {
    const e = mk();
    e.start();
    e.rejected(Ev.ball(id(), 0, ballInput({ extra: 'WIDE', wicket: { kind: 'BOWLED', playerOutId: null, fielderId: null } })));
    e.rejected(Ev.ball(id(), 0, ballInput({ extra: 'NO_BALL', wicket: { kind: 'LBW', playerOutId: null, fielderId: null } })));
    e.rejected(Ev.ball(id(), 0, ballInput({ wicket: { kind: 'CAUGHT', playerOutId: 'a2', fielderId: null } })));
    e.rejected(Ev.ball(id(), 0, ballInput({ runs: 2, wicket: { kind: 'CAUGHT', playerOutId: null, fielderId: null } })));
    e.rejected(Ev.ball(id(), 0, ballInput({ runs: 5, boundary: true })));
    e.rejected(Ev.ball(id(), 0, ballInput({ runs: 9 })));
    const s = e.ball(ballInput({ extra: 'WIDE', wicket: { kind: 'STUMPED', playerOutId: null, fielderId: 'b11' } }));
    expect(s.current!.wickets).toBe(1);
    expect(s.current!.runs).toBe(1);
    expect(s.current!.bowlers.get('b1')!.wickets).toBe(1);
  });

  it('full match chase: win by wickets', () => {
    const e = mk(config(2));
    e.start();
    e.ball(Ball.runs(4)); e.ball(Ball.runs(4)); e.dots(4);
    e.bowler('b2'); e.dots(6);
    let s = e.state;
    expect(s.innings[0].completed).toBe(true);
    expect(s.innings[0].endReason).toBe('Overs completed');
    expect(s.status).toBe('INNINGS_BREAK');
    expect(s.pending).toBe('START_INNINGS');
    expect(s.nextBattingTeamId()).toBe('b');
    expect(e.rejected(Ev.startInnings(id(), 0, 'a', 'a3', 'a4', 'b1'))).toContain('should bat');
    s = e.start('b', 'a');
    expect(s.current!.target).toBe(9);
    e.ball(Ball.runs(6));
    expect(e.state.current!.runsNeeded).toBe(3);
    s = e.ball(Ball.runs(4));
    expect(s.status).toBe('COMPLETED');
    expect(s.result!.type).toBe('WIN_BY_WICKETS');
    expect(s.result!.text).toBe('Team b won by 10 wickets (10 balls left)');
    expect(s.lastHighlights.some((h) => h.type === 'MATCH_WON')).toBe(true);
    expect(s.pending).toBe('MATCH_COMPLETE');
    expect(e.rejected(Ev.ball(id(), 0, Ball.dot())).length).toBeGreaterThan(0);
  });

  it('all out and defend: win by runs', () => {
    const e = mk(config(5, 3, 3));
    e.start();
    e.ball(Ball.runs(6));
    e.ball(Ball.wicket('BOWLED')); e.batter('a3');
    const s1 = e.ball(Ball.wicket('LBW'));
    expect(s1.innings[0].completed).toBe(true);
    expect(s1.innings[0].endReason).toBe('All out');
    e.start('b', 'a');
    e.ball(Ball.runs(2)); e.ball(Ball.wicket('BOWLED')); e.batter('b3');
    const s = e.ball(Ball.wicket('BOWLED'));
    expect(s.result!.type).toBe('WIN_BY_RUNS');
    expect(s.result!.text).toBe('Team a won by 4 runs');
    expect(Scorecard.from(s).innings[0].total.startsWith('6 all out')).toBe(true);
  });

  it('tie then super over', () => {
    const e = mk(config(1));
    e.start(); e.ball(Ball.runs(4)); e.dots(5);
    e.start('b', 'a'); e.ball(Ball.runs(2)); e.ball(Ball.runs(2)); e.dots(4);
    let s = e.state;
    expect(s.result!.type).toBe('TIE');
    expect(s.pending).toBe('START_INNINGS');
    expect(s.nextBattingTeamId()).toBe('b');
    e.rejected(Ev.startInnings(id(), 0, 'a', 'a1', 'a2', 'b1', true));
    e.start('b', 'a', true, 'b1', 'b2', 'a3');
    e.ball(Ball.runs(6)); e.ball(Ball.wicket('BOWLED')); e.batter('b3');
    s = e.ball(Ball.wicket('BOWLED'));
    expect(s.current!.completed).toBe(true);
    e.start('a', 'b', true, 'a1', 'a2', 'b5');
    expect(e.state.current!.target).toBe(7);
    e.ball(Ball.runs(6)); s = e.ball(Ball.runs(1));
    expect(s.result!.type).toBe('WIN_SUPER_OVER');
    expect(s.result!.winnerTeamId).toBe('a');
  });

  it('undo restores previous state', () => {
    const e = mk();
    e.start(); e.ball(Ball.runs(1));
    const before = e.state.current!.runs;
    e.ball(Ball.runs(6));
    expect(e.state.current!.runs).toBe(before + 6);
    e.e.undo();
    expect(e.state.current!.runs).toBe(before);
    expect(e.state.current!.strikerId).toBe('a2');
    e.ball(Ball.wicket('BOWLED'));
    e.e.undo();
    expect(e.state.current!.wickets).toBe(0);
    expect(e.state.pending).toBe('NONE');
    expect(e.e.audit().some((a) => a.action === 'undo')).toBe(true);
  });

  it('edit earlier ball recalculates everything', () => {
    const e = mk();
    e.start();
    e.ball(Ball.runs(1));
    const target = e.e.lastEvent()!;
    e.ball(Ball.runs(4)); e.ball(Ball.dot());
    const r = e.e.replace(target.id, Ev.ball(target.id, 0, Ball.runs(2)));
    expect(r.kind).toBe('Applied');
    const inn = e.state.current!;
    expect(inn.runs).toBe(6);
    expect(inn.batters.get('a1')!.runs).toBe(6);
    expect(inn.batters.get('a2')!.balls).toBe(0);
    expect(e.e.audit().some((a) => a.action === 'edit')).toBe(true);
  });

  it('edit that invalidates later events is rejected', () => {
    const e = mk();
    e.start();
    e.ball(Ball.dot());
    const target = e.e.lastEvent()!;
    e.ball(Ball.wicket('BOWLED')); e.batter('a3');
    const r = e.e.replace(target.id, Ev.ball(target.id, 0, Ball.wicket('BOWLED')));
    expect(r.kind).toBe('Rejected');
    expect(e.state.current!.wickets).toBe(1);
  });

  it('duplicate event ids are applied once', () => {
    const e = mk();
    e.start();
    const ball = Ev.ball('dup-1', 0, Ball.runs(4));
    expect(e.e.apply(ball).kind).toBe('Applied');
    expect(e.e.apply(ball).kind).toBe('Duplicate');
    expect(e.state.current!.runs).toBe(4);
  });

  it('bowler over quota enforced', () => {
    const e = mk(config(4, 11, 11, matchRules({ oversPerInnings: 4, maxOversPerBowler: 1 })));
    e.start(); e.dots(6); e.bowler('b2'); e.dots(6);
    expect(e.rejected(Ev.changeBowler(id(), 0, 'b1'))).toContain('all 1 overs');
    e.bowler('b3');
  });

  it('hat-trick and fifty highlights', () => {
    const e = mk(config(20));
    e.start();
    for (let i = 0; i < 6; i++) e.ball(Ball.runs(6));
    e.bowler('b2'); e.ball(Ball.runs(1));
    e.ball(Ball.runs(6)); e.ball(Ball.runs(4));
    expect(e.state.lastHighlights.some((h) => h.type === 'FIFTY')).toBe(false);
    const s50 = e.ball(Ball.runs(4));
    expect(s50.lastHighlights.some((h) => h.type === 'FIFTY' && h.playerId === 'a1')).toBe(true);
    expect(e.state.commentary.some((c) => c.kind === 'MILESTONE' && c.text.startsWith('FIFTY'))).toBe(true);
    const e2 = mk(config(20));
    e2.start();
    e2.ball(Ball.wicket('BOWLED')); e2.batter('a3');
    e2.ball(Ball.wide());
    e2.ball(Ball.wicket('LBW')); e2.batter('a4');
    const s = e2.ball(Ball.wicket('CAUGHT', 'b2'));
    expect(s.lastHighlights.some((h) => h.type === 'HAT_TRICK' && h.playerId === 'b1')).toBe(true);
  });

  it('retired hurt is not a wicket and can return', () => {
    const e = mk();
    e.start(); e.ball(Ball.runs(2));
    let s = e.ok(Ev.batterLeaves(id(), 0, 'a1', 'RETIRED_HURT'));
    expect(s.current!.wickets).toBe(0);
    expect(s.pending).toBe('SELECT_BATTER');
    e.batter('a3');
    e.ball(Ball.wicket('BOWLED'));
    s = e.batter('a1');
    expect(s.current!.strikerId).toBe('a1');
    expect(s.current!.batters.get('a1')!.runs).toBe(2);
    s = e.ok(Ev.batterLeaves(id(), 0, 'a1', 'RETIRED_OUT'));
    expect(s.current!.wickets).toBe(2);
  });

  it('penalty runs and revised target', () => {
    const e = mk(config(10));
    e.start(); e.ball(Ball.runs(4));
    let s = e.ok(Ev.penalty(id(), 0, 'a', 5));
    expect(s.current!.runs).toBe(9);
    expect(s.current!.extras.penalties).toBe(5);
    e.ok(Ev.endInnings(id(), 0, 'Rain'));
    e.ok(Ev.reviseTarget(id(), 0, 5, 7));
    s = e.start('b', 'a');
    expect(s.current!.maxOvers).toBe(5);
    expect(s.current!.target).toBe(7);
    s = e.ball(Ball.runs(6));
    expect(s.current!.runsNeeded).toBe(1);
    expect(s.current!.requiredRunRate!).toBeCloseTo((1.0 * 6) / 29, 9);
  });

  it('last man stands bats alone', () => {
    const e = mk(config(5, 3, 3, matchRules({ oversPerInnings: 5, lastManStands: true })));
    e.start();
    e.ball(Ball.wicket('BOWLED')); e.batter('a3');
    let s = e.ball(Ball.wicket('BOWLED'));
    expect(s.pending).toBe('NONE');
    expect(s.current!.strikerId).toBe('a2');
    s = e.ball(Ball.runs(1));
    expect(s.current!.strikerId).toBe('a2');
    s = e.ball(Ball.wicket('BOWLED'));
    expect(s.current!.completed).toBe(true);
  });

  it('codec round trip reproduces state', () => {
    const e = mk();
    e.start(); e.ball(Ball.runs(4)); e.ball(Ball.noBall(1)); e.ball(Ball.dot()); e.ball(Ball.wicket('CAUGHT', 'b2'));
    e.batter('a3'); e.ok(Ev.commentaryNote(id(), 0, 'Great "catch"\nby b2'));
    const json = encodeMatch(e.e.config, e.e.getEvents());
    const { config: cfg, events } = decodeMatch(json);
    const e2 = new MatchEngine(cfg, events);
    expect(e2.state.current!.runs).toBe(e.state.current!.runs);
    expect(e2.state.commentary.map((c) => c.text)).toEqual(e.state.commentary.map((c) => c.text));
    expect(Scorecard.from(e2.state).toCsv()).toBe(Scorecard.from(e.state).toCsv());
  });

  it('scorecard and career stats come from real data', () => {
    const e = mk(config(1));
    e.start(); e.ball(Ball.runs(6)); e.ball(Ball.runs(4)); e.ball(Ball.wicket('CAUGHT', 'b9')); e.batter('a3');
    e.dots(3);
    e.start('b', 'a'); e.dots(6);
    const card = Scorecard.from(e.state);
    expect(card.result).toBe('Team a won by 10 runs');
    const row = card.innings[0].batting[0];
    expect([row.runs, row.balls, row.fours, row.sixes]).toEqual([10, 3, 1, 1]);
    expect(card.toCsv()).toContain('Player a1,c Player b9 b Player b1,10,3,1,1,333.33');
    expect(card.toJson()).toContain('"overByOver":[{"over":1,"runs":10}]');
    const stats = CareerStats.compute([e.state, e.state]);
    const a1 = stats.get('a1')!;
    expect([a1.matches, a1.runs, a1.innings]).toEqual([2, 20, 2]);
    expect(a1.battingAverage!).toBeCloseTo(10, 9);
    const b1 = stats.get('b1')!;
    expect(b1.wickets).toBe(2);
    expect(b1.bestBowlingText).toBe('1/10');
    expect(b1.economy).toBeCloseTo(10, 9);
    expect(Math.trunc(a1.highest / 10)).toBe(1);
  });
});
