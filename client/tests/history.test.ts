import { expect, it } from 'vitest';
import { DemoMatch, MatchState, MatchResult } from '../src/core/scoring';
import { historySummary } from '../src/core/overlay/history';

it('history graphics count only completed local records and use team identity for wins', () => {
  const cfg = DemoMatch.config();
  const won = new MatchState(cfg);
  won.status = 'COMPLETED';
  won.result = new MatchResult('WIN_BY_RUNS', cfg.teamA.id, 10, 0, 'Won by 10 runs');
  const incomplete = new MatchState(cfg);
  const summary = historySummary(cfg, [won, incomplete]);
  expect(summary.headToHead[0].value).toBe('1 wins');
  expect(summary.headToHead[1].value).toBe('0 wins');
  expect(summary.headToHead[2].value).toBe('1');
  expect(summary.standings[0].value).toBe('P 1   W 1');
});

it('history graphics distinguish tied matches from wins', () => {
  const cfg = DemoMatch.config();
  const tied = new MatchState(cfg);
  tied.status = 'COMPLETED';
  tied.result = new MatchResult('TIE', null, 0, 0, 'Match tied');
  const summary = historySummary(cfg, [tied]);
  expect(summary.headToHead[0].value).toBe('0 wins');
  expect(summary.headToHead[3].value).toBe('1');
  expect(summary.standings.every((s) => s.value === 'P 1   W 0')).toBe(true);
});
