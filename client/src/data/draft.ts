/* Everything the match wizard collects. Saved as a draft so an unfinished setup is never lost (port of MatchDraft). */
import type { TossDecision } from '../core/scoring';
import { uuid } from '../core/util';

export interface MatchDraft {
  id: string;
  title: string;
  tournament: string;
  venue: string;
  dateMillis: number;
  teamAId: string | null;
  teamBId: string | null;
  overs: number;
  ballsPerOver: number;
  inningsPerSide: number;
  lastManStands: boolean;
  maxOversPerBowler: number | null;
  wideRuns: number;
  noBallRuns: number;
  freeHit: boolean;
  xiA: string[];
  xiB: string[];
  tossWinnerId: string | null;
  tossDecision: TossDecision | null;
  umpires: string;
  commentators: string;
  /** Score only (no player names) for team A / B. A team without players is always score-only. */
  scoreOnlyA: boolean;
  scoreOnlyB: boolean;
  /** Number of players in a score-only team (decides when the side is all out). */
  scoreOnlyCountA: number;
  scoreOnlyCountB: number;
}

export function newDraft(over: Partial<MatchDraft> = {}): MatchDraft {
  return {
    id: uuid(), title: '', tournament: '', venue: '', dateMillis: Date.now(), teamAId: null, teamBId: null, overs: 20, ballsPerOver: 6,
    inningsPerSide: 1, lastManStands: false, maxOversPerBowler: 4, wideRuns: 1, noBallRuns: 1, freeHit: true, xiA: [], xiB: [],
    tossWinnerId: null, tossDecision: null, umpires: '', commentators: '', scoreOnlyA: false, scoreOnlyB: false, scoreOnlyCountA: 11, scoreOnlyCountB: 11, ...over,
  };
}

export function draftToJson(d: MatchDraft): string {
  return JSON.stringify({
    id: d.id, title: d.title, tournament: d.tournament, venue: d.venue, dateMillis: d.dateMillis, teamAId: d.teamAId, teamBId: d.teamBId,
    overs: d.overs, ballsPerOver: d.ballsPerOver, inningsPerSide: d.inningsPerSide, lastManStands: d.lastManStands, maxOversPerBowler: d.maxOversPerBowler,
    wideRuns: d.wideRuns, noBallRuns: d.noBallRuns, freeHit: d.freeHit, xiA: d.xiA, xiB: d.xiB, tossWinnerId: d.tossWinnerId,
    tossDecision: d.tossDecision, umpires: d.umpires, commentators: d.commentators,
    scoreOnlyA: d.scoreOnlyA, scoreOnlyB: d.scoreOnlyB, scoreOnlyCountA: d.scoreOnlyCountA, scoreOnlyCountB: d.scoreOnlyCountB,
  });
}

export function draftFromJson(s: string): MatchDraft {
  const o = JSON.parse(s) as Record<string, unknown>;
  if (typeof o.id !== 'string') throw new Error('Invalid draft');
  const str = (k: string, d = '') => (typeof o[k] === 'string' ? (o[k] as string) : d);
  const strN = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : null);
  const int = (k: string, d: number) => (typeof o[k] === 'number' && Number.isFinite(o[k]) ? Math.trunc(o[k] as number) : d);
  const intN = (k: string) => (typeof o[k] === 'number' && Number.isFinite(o[k]) ? Math.trunc(o[k] as number) : null);
  const bool = (k: string, d = false) => (typeof o[k] === 'boolean' ? (o[k] as boolean) : d);
  const strs = (k: string) => (Array.isArray(o[k]) ? (o[k] as unknown[]).filter((x): x is string => typeof x === 'string') : []);
  const toss = strN('tossDecision');
  return {
    id: o.id, title: str('title'), tournament: str('tournament'), venue: str('venue'), dateMillis: int('dateMillis', Date.now()),
    teamAId: strN('teamAId'), teamBId: strN('teamBId'), overs: int('overs', 20), ballsPerOver: int('ballsPerOver', 6),
    inningsPerSide: int('inningsPerSide', 1), lastManStands: bool('lastManStands'), maxOversPerBowler: intN('maxOversPerBowler'),
    wideRuns: int('wideRuns', 1), noBallRuns: int('noBallRuns', 1), freeHit: bool('freeHit', true), xiA: strs('xiA'), xiB: strs('xiB'),
    tossWinnerId: strN('tossWinnerId'), tossDecision: toss === 'BAT' || toss === 'BOWL' ? toss : null,
    umpires: str('umpires'), commentators: str('commentators'),
    scoreOnlyA: bool('scoreOnlyA'), scoreOnlyB: bool('scoreOnlyB'),
    scoreOnlyCountA: Math.max(2, Math.min(15, int('scoreOnlyCountA', 11))), scoreOnlyCountB: Math.max(2, Math.min(15, int('scoreOnlyCountB', 11))),
  };
}
