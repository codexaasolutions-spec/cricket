/*
 * Derived match state. Port of State.kt. Instances are produced by the engine by replaying events
 * into fresh objects and are treated as immutable snapshots after a replay finishes.
 */
import type { BallInput, MatchConfig } from './model';
import { isLegal } from './model';
import { idiv } from '../util';

export class DismissalInfo {
  constructor(
    readonly kind: string,
    readonly bowlerId: string | null,
    readonly fielderId: string | null,
    readonly countsAsWicket: boolean,
  ) {}

  describe(config: MatchConfig): string {
    const b = this.bowlerId != null ? config.player(this.bowlerId)?.shortName ?? null : null;
    const f = this.fielderId != null ? config.player(this.fielderId)?.shortName ?? null : null;
    switch (this.kind) {
      case 'bowled':
        return `b ${b}`;
      case 'lbw':
        return `lbw b ${b}`;
      case 'caught':
        return f != null && this.fielderId === this.bowlerId ? `c & b ${b}` : f != null ? `c ${f} b ${b}` : `c ? b ${b}`;
      case 'stumped':
        return `st ${f ?? '?'} b ${b}`;
      case 'hit wicket':
        return `hit wicket b ${b}`;
      case 'run out':
        return f != null ? `run out (${f})` : 'run out';
      default:
        return this.kind;
    }
  }
}

export class BatterStats {
  runs = 0;
  balls = 0;
  fours = 0;
  sixes = 0;
  dots = 0;
  dismissal: DismissalInfo | null = null;
  retiredHurt = false;
  constructor(readonly playerId: string, readonly position: number) {}
  get isOut(): boolean {
    return this.dismissal?.countsAsWicket === true;
  }
  get strikeRate(): number {
    return this.balls === 0 ? 0 : (this.runs * 100) / this.balls;
  }
}

export class BowlerStats {
  legalBalls = 0;
  runsConceded = 0;
  wickets = 0;
  maidens = 0;
  wides = 0;
  noBalls = 0;
  dots = 0;
  foursConceded = 0;
  sixesConceded = 0;
  constructor(readonly playerId: string) {}
  oversText(ballsPerOver: number): string {
    const t = `${idiv(this.legalBalls, ballsPerOver)}.${this.legalBalls % ballsPerOver}`;
    return t.endsWith('.0') ? t.slice(0, -2) : t;
  }
  economy(ballsPerOver: number): number {
    return this.legalBalls === 0 ? 0 : (this.runsConceded * ballsPerOver) / this.legalBalls;
  }
  figures(): string {
    return `${this.wickets}-${this.runsConceded}`;
  }
}

export class Extras {
  wides = 0;
  noBalls = 0;
  byes = 0;
  legByes = 0;
  penalties = 0;
  get total(): number {
    return this.wides + this.noBalls + this.byes + this.legByes + this.penalties;
  }
  describe(): string {
    return `${this.total} (w ${this.wides}, nb ${this.noBalls}, b ${this.byes}, lb ${this.legByes}${this.penalties > 0 ? `, p ${this.penalties}` : ''})`;
  }
}

export class BallRecord {
  constructor(
    readonly eventId: string,
    readonly overIndex: number,
    /** Legal balls in the over after this delivery (0 for an illegal first delivery). */
    readonly ballInOver: number,
    readonly bowlerId: string,
    readonly strikerId: string,
    readonly nonStrikerId: string | null,
    readonly input: BallInput,
    readonly batterRuns: number,
    readonly extraRuns: number,
    readonly wasFreeHit: boolean,
    readonly wicketPlayerId: string | null,
    readonly scoreAfter: number,
    readonly wicketsAfter: number,
  ) {}

  get totalRuns(): number {
    return this.batterRuns + this.extraRuns;
  }
  get isLegal(): boolean {
    return isLegal(this.input);
  }
  get isWicket(): boolean {
    return this.wicketPlayerId != null;
  }

  /** Short label used on the "this over" strip: 0, 4, 6, W, 1Wd, Nb+4, 2Lb ... */
  get label(): string {
    let base: string;
    const i = this.input;
    switch (i.extra) {
      case 'NONE':
        base = `${this.batterRuns}`;
        break;
      case 'WIDE':
        base = this.extraRuns === 1 ? 'Wd' : `${this.extraRuns}Wd`;
        break;
      case 'NO_BALL':
        if (i.runs === 0) base = 'Nb';
        else if (i.noBallKind === 'BAT') base = `Nb+${i.runs}`;
        else if (i.noBallKind === 'BYE') base = `Nb+${i.runs}b`;
        else base = `Nb+${i.runs}lb`;
        break;
      case 'BYE':
        base = `${i.runs}B`;
        break;
      case 'LEG_BYE':
        base = `${i.runs}Lb`;
        break;
    }
    if (!this.isWicket) return base;
    return i.extra === 'NONE' && this.batterRuns === 0 ? 'W' : `${base}+W`;
  }

  overBallText(_ballsPerOver?: number): string {
    return `${this.overIndex}.${this.ballInOver}`;
  }
}

export class OverSummary {
  readonly bowlerIds: Set<string>;
  readonly balls: BallRecord[] = [];
  runs = 0;
  bowlerRuns = 0;
  wickets = 0;
  legalBalls = 0;
  completed = false;
  maiden = false;
  constructor(readonly index: number, firstBowlerId: string) {
    this.bowlerIds = new Set([firstBowlerId]);
  }
  get firstBowlerId(): string {
    return this.bowlerIds.values().next().value as string;
  }
  get lastBowlerId(): string {
    return [...this.bowlerIds][this.bowlerIds.size - 1];
  }
}

export class FallOfWicket {
  constructor(readonly wicketNumber: number, readonly score: number, readonly legalBalls: number, readonly playerId: string) {}
  oversText(bpo: number): string {
    return `${idiv(this.legalBalls, bpo)}.${this.legalBalls % bpo}`;
  }
}

export class Partnership {
  runs = 0;
  balls = 0;
  batter1Runs = 0;
  batter2Runs = 0;
  ended = false;
  constructor(readonly wicketNumber: number, readonly batter1Id: string, readonly batter2Id: string) {}
}

export class InningsState {
  runs = 0;
  wickets = 0;
  legalBalls = 0;
  readonly extras = new Extras();
  readonly batters = new Map<string, BatterStats>();
  readonly bowlers = new Map<string, BowlerStats>();
  strikerId: string | null = null;
  nonStrikerId: string | null = null;
  bowlerId: string | null = null;
  lastOverBowlerId: string | null = null;
  readonly overs: OverSummary[] = [];
  readonly balls: BallRecord[] = [];
  readonly fallOfWickets: FallOfWicket[] = [];
  readonly partnerships: Partnership[] = [];
  freeHitNext = false;
  completed = false;
  endReason: string | null = null;
  /** Target to win, set for chasing innings (null when batting first). */
  target: number | null = null;
  revisedTarget: number | null = null;

  constructor(
    readonly index: number,
    readonly battingTeamId: string,
    readonly bowlingTeamId: string,
    readonly isSuperOver: boolean,
    public maxOvers: number,
    readonly maxWickets: number,
    readonly ballsPerOver: number,
  ) {}

  get maxBalls(): number {
    return this.maxOvers * this.ballsPerOver;
  }
  get ballsRemaining(): number {
    return Math.max(0, this.maxBalls - this.legalBalls);
  }
  get oversText(): string {
    return `${idiv(this.legalBalls, this.ballsPerOver)}.${this.legalBalls % this.ballsPerOver}`;
  }
  get oversDecimal(): number {
    return idiv(this.legalBalls, this.ballsPerOver) + (this.legalBalls % this.ballsPerOver) / 10;
  }
  get currentRunRate(): number {
    return this.legalBalls === 0 ? 0 : (this.runs * this.ballsPerOver) / this.legalBalls;
  }
  get runsNeeded(): number | null {
    return this.target == null ? null : Math.max(0, this.target - this.runs);
  }
  get requiredRunRate(): number | null {
    const need = this.runsNeeded;
    if (need == null) return null;
    if (this.ballsRemaining === 0) return null;
    return (need * this.ballsPerOver) / this.ballsRemaining;
  }
  get currentPartnership(): Partnership | null {
    const p = this.partnerships[this.partnerships.length - 1];
    return p && !p.ended ? p : null;
  }
  get currentOver(): OverSummary | null {
    const o = this.overs[this.overs.length - 1];
    return o && !o.completed ? o : null;
  }
  recentBalls(n: number): BallRecord[] {
    return this.balls.slice(Math.max(0, this.balls.length - n));
  }
  /** Balls of the over in progress; if the over just finished, the finished over (for the strip). */
  get thisOverBalls(): BallRecord[] {
    return this.overs[this.overs.length - 1]?.balls ?? [];
  }
}

export type PendingAction = 'START_INNINGS' | 'SELECT_BATTER' | 'SELECT_BOWLER' | 'NONE' | 'MATCH_COMPLETE';
export type MatchStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'INNINGS_BREAK' | 'COMPLETED' | 'ABANDONED';
export type ResultType = 'WIN_BY_RUNS' | 'WIN_BY_WICKETS' | 'WIN_BY_INNINGS' | 'TIE' | 'DRAW' | 'NO_RESULT' | 'WIN_SUPER_OVER';

export class MatchResult {
  constructor(
    readonly type: ResultType,
    readonly winnerTeamId: string | null,
    readonly margin: number,
    readonly ballsRemaining: number,
    readonly text: string,
  ) {}
}

export type HighlightType =
  | 'FOUR'
  | 'SIX'
  | 'WICKET'
  | 'NO_BALL'
  | 'WIDE'
  | 'FREE_HIT'
  | 'FIFTY'
  | 'HUNDRED'
  | 'HAT_TRICK'
  | 'FIVE_WICKETS'
  | 'END_OF_OVER'
  | 'INNINGS_BREAK'
  | 'MATCH_WON';

/** Declaration order of HighlightType in Kotlin (used for sorted maps and UI lists). */
export const HIGHLIGHT_TYPES: HighlightType[] = [
  'FOUR', 'SIX', 'WICKET', 'NO_BALL', 'WIDE', 'FREE_HIT', 'FIFTY', 'HUNDRED', 'HAT_TRICK', 'END_OF_OVER', 'INNINGS_BREAK', 'MATCH_WON', 'FIVE_WICKETS',
];

export interface Highlight {
  type: HighlightType;
  playerId: string | null;
  text: string;
}

export function highlight(type: HighlightType, playerId: string | null = null, text = ''): Highlight {
  return { type, playerId, text };
}

export type CommentaryKind = 'BALL' | 'WICKET' | 'BOUNDARY' | 'OVER' | 'INNINGS' | 'NOTE' | 'MILESTONE';

export interface CommentaryEntry {
  eventId: string;
  overText: string;
  text: string;
  kind: CommentaryKind;
}

export class MatchState {
  readonly innings: InningsState[] = [];
  status: MatchStatus = 'NOT_STARTED';
  pending: PendingAction = 'START_INNINGS';
  result: MatchResult | null = null;
  playerOfMatchId: string | null = null;
  readonly commentary: CommentaryEntry[] = [];
  /** Highlights produced by the most recent event only (drives broadcast animations). */
  lastHighlights: Highlight[] = [];
  lastEventId: string | null = null;
  /** Number of events replayed into this state (grows with scoring, shrinks with undo). */
  eventCount = 0;
  readonly pendingPenalties = new Map<string, number>();
  pendingOversOverride: number | null = null;
  pendingTargetOverride: number | null = null;

  constructor(readonly config: MatchConfig) {}

  get current(): InningsState | null {
    return this.innings[this.innings.length - 1] ?? null;
  }
  get activeInnings(): InningsState | null {
    const c = this.current;
    return c && !c.completed ? c : null;
  }

  teamTotal(teamId: string, includeSuperOver = false): number {
    return this.innings.filter((i) => i.battingTeamId === teamId && i.isSuperOver === includeSuperOver).reduce((s, i) => s + i.runs, 0);
  }

  /** Team expected to bat in the next innings, or null if it cannot be determined. */
  nextBattingTeamId(): string | null {
    const last = this.current;
    if (last == null) return this.config.battingFirstTeamId();
    // After a tie, the side that batted second bats first in the super over.
    if (this.isTiedAwaitingSuperOver()) return last.battingTeamId;
    return last.bowlingTeamId;
  }

  isTiedAwaitingSuperOver(): boolean {
    return this.result?.type === 'TIE' && this.status === 'COMPLETED';
  }

  scoreLine(inn: InningsState): string {
    return `${inn.runs}/${inn.wickets} (${inn.oversText})`;
  }
}
