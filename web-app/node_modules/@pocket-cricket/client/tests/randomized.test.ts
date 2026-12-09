// Port of RandomizedInvariantTest.kt — plays random matches through the real engine and checks scorebook identities.
import { describe, expect, it } from 'vitest';
import { DemoMatch, MatchEngine, Scorecard, decodeMatch, encodeMatch, type InningsState, type MatchConfig } from '../src/core/scoring';

function checkInnings(inn: InningsState, cfg: MatchConfig, ctx: string) {
  const batters = [...inn.batters.values()];
  const bowlers = [...inn.bowlers.values()];
  const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);
  expect(inn.runs, `${ctx}: total = batters + extras`).toBe(sum(batters, (b) => b.runs) + inn.extras.total);
  expect(inn.runs, `${ctx}: total = bowlers + byes + lb + pen`).toBe(sum(bowlers, (b) => b.runsConceded) + inn.extras.byes + inn.extras.legByes + inn.extras.penalties);
  expect(inn.legalBalls, `${ctx}: legal balls`).toBe(sum(bowlers, (b) => b.legalBalls));
  expect(inn.wickets, `${ctx}: wickets`).toBe(batters.filter((b) => b.isOut).length);
  expect(inn.wickets, `${ctx}: fow`).toBe(inn.fallOfWickets.length);
  expect(inn.legalBalls <= inn.maxBalls, `${ctx}: overs limit`).toBe(true);
  expect(inn.wickets <= inn.maxWickets, `${ctx}: wickets limit`).toBe(true);
  expect(sum(bowlers, (b) => b.wickets), `${ctx}: bowler wickets`).toBe(batters.filter((b) => b.dismissal?.bowlerId != null).length);
  expect(sum(batters, (b) => b.balls), `${ctx}: balls faced`).toBe(inn.balls.filter((b) => b.input.extra !== 'WIDE').length);
  for (const o of inn.overs) {
    if (o.completed && o.legalBalls === inn.ballsPerOver) expect(o.maiden, `${ctx}: maiden`).toBe(o.bowlerIds.size === 1 && o.bowlerRuns === 0);
  }
  const overBowlers = inn.overs.map((o) => o.firstBowlerId);
  for (let i = 1; i < overBowlers.length; i++) expect(overBowlers[i], `${ctx}: consecutive overs`).not.toBe(overBowlers[i - 1]);
  const max = cfg.rules.maxOversPerBowler;
  if (max != null) for (const b of bowlers) expect(b.legalBalls <= max * inn.ballsPerOver, `${ctx}: quota`).toBe(true);
  if (inn.target != null && inn.completed && inn.endReason === 'Target reached') expect(inn.runs >= inn.target).toBe(true);
}

describe('Randomized invariants', () => {
  it('accounting identities hold for random matches', () => {
    let completed = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const overs = [2, 5, 10, 20][seed % 4];
      const engine = DemoMatch.play(seed, DemoMatch.config(overs), Number.MAX_SAFE_INTEGER, true);
      const s = engine.state;
      s.innings.forEach((inn, i) => checkInnings(inn, s.config, `seed ${seed} innings ${i}`));
      if (s.status === 'COMPLETED') completed++;
      const { config: cfg, events } = decodeMatch(encodeMatch(engine.config, engine.getEvents()));
      expect(Scorecard.from(new MatchEngine(cfg, events).state).toCsv(), `seed ${seed}`).toBe(Scorecard.from(s).toCsv());
      if (seed % 25 === 0) {
        const e2 = new MatchEngine(cfg, events);
        while (e2.undo() != null) { /* undo everything */ }
        expect(e2.state.pending).toBe('START_INNINGS');
      }
    }
    expect(completed, `completed ${completed}`).toBeGreaterThan(250);
  }, 600_000);

  it('results are consistent with scores', () => {
    for (let seed = 500; seed <= 700; seed++) {
      const s = DemoMatch.play(seed, DemoMatch.config(5)).state;
      const r = s.result;
      if (!r) continue;
      const [first, second] = s.innings;
      switch (r.type) {
        case 'WIN_BY_RUNS':
          expect(first.runs > second.runs).toBe(true);
          expect(r.margin).toBe(first.runs - second.runs);
          expect(r.winnerTeamId).toBe(first.battingTeamId);
          break;
        case 'WIN_BY_WICKETS':
          expect(second.runs > first.runs).toBe(true);
          expect(r.margin).toBe(second.maxWickets - second.wickets);
          break;
        case 'TIE':
          expect(first.runs).toBe(second.runs);
          break;
        default:
          throw new Error(`unexpected ${r.type}`);
      }
    }
  }, 600_000);
});
