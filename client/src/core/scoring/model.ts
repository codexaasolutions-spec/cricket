/*
 * Match configuration, ball input and events.
 * TypeScript port of the original Kotlin Model.kt (the Android source has since been removed).
 */

export class RuleViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RuleViolation';
  }
}

export type PlayerRole = 'BATTER' | 'BOWLER' | 'ALL_ROUNDER' | 'WICKET_KEEPER';
export const PLAYER_ROLES: PlayerRole[] = ['BATTER', 'BOWLER', 'ALL_ROUNDER', 'WICKET_KEEPER'];

export interface PlayerRef {
  id: string;
  name: string;
  shortName: string;
  jersey: number | null;
  role: PlayerRole;
  isCaptain: boolean;
  isWicketKeeper: boolean;
}

export function playerRef(p: Partial<PlayerRef> & { id: string; name: string }): PlayerRef {
  return {
    id: p.id,
    name: p.name,
    shortName: p.shortName ?? p.name,
    jersey: p.jersey ?? null,
    role: p.role ?? 'BATTER',
    isCaptain: p.isCaptain ?? false,
    isWicketKeeper: p.isWicketKeeper ?? false,
  };
}

/** A team as it plays in one match. Colours are ARGB numbers (unsigned 32-bit). */
export interface TeamSheet {
  id: string;
  name: string;
  shortName: string;
  primaryColor: number;
  secondaryColor: number;
  players: PlayerRef[];
  logoPath: string | null;
  /**
   * Team entered without real players: the app plays numbered placeholders, chooses batters and
   * bowlers automatically, and shows only the team score (no player names) on screen and in graphics.
   */
  scoreOnly: boolean;
}

export function teamSheet(t: Partial<TeamSheet> & { id: string; name: string; shortName: string; players: PlayerRef[] }): TeamSheet {
  return {
    id: t.id,
    name: t.name,
    shortName: t.shortName,
    primaryColor: t.primaryColor ?? 0xff1565c0,
    secondaryColor: t.secondaryColor ?? 0xffffffff,
    players: t.players,
    logoPath: t.logoPath ?? null,
    scoreOnly: t.scoreOnly ?? false,
  };
}

export function teamPlayer(t: TeamSheet, id: string): PlayerRef | undefined {
  return t.players.find((p) => p.id === id);
}

export interface MatchRules {
  oversPerInnings: number;
  ballsPerOver: number;
  inningsPerSide: number;
  lastManStands: boolean;
  maxOversPerBowler: number | null;
  wideRuns: number;
  noBallRuns: number;
  freeHitOnNoBall: boolean;
}

function requireRule(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

export function matchRules(r: Partial<MatchRules> & { oversPerInnings: number }): MatchRules {
  const rules: MatchRules = {
    oversPerInnings: r.oversPerInnings,
    ballsPerOver: r.ballsPerOver ?? 6,
    inningsPerSide: r.inningsPerSide ?? 1,
    lastManStands: r.lastManStands ?? false,
    maxOversPerBowler: r.maxOversPerBowler ?? null,
    wideRuns: r.wideRuns ?? 1,
    noBallRuns: r.noBallRuns ?? 1,
    freeHitOnNoBall: r.freeHitOnNoBall ?? true,
  };
  requireRule(Number.isInteger(rules.oversPerInnings) && rules.oversPerInnings >= 1 && rules.oversPerInnings <= 200, 'Overs per innings must be between 1 and 200');
  requireRule(Number.isInteger(rules.ballsPerOver) && rules.ballsPerOver >= 4 && rules.ballsPerOver <= 10, 'Balls per over must be between 4 and 10');
  requireRule(rules.inningsPerSide === 1 || rules.inningsPerSide === 2, 'Innings per side must be 1 or 2');
  requireRule(rules.maxOversPerBowler === null || rules.maxOversPerBowler >= 1, 'Max overs per bowler must be at least 1');
  requireRule(rules.wideRuns >= 0 && rules.wideRuns <= 5 && rules.noBallRuns >= 0 && rules.noBallRuns <= 5, 'Wide / no-ball runs must be 0 to 5');
  return rules;
}

/** Sensible bowler limits for common formats: one fifth of the overs, rounded up. */
export function rulesForOvers(overs: number): MatchRules {
  return matchRules({ oversPerInnings: overs, maxOversPerBowler: overs >= 5 ? Math.trunc((overs + 4) / 5) : null });
}

export type TossDecision = 'BAT' | 'BOWL';

export interface MatchConfigInit {
  id: string;
  title: string;
  tournament?: string;
  venue?: string;
  dateMillis?: number;
  teamA: TeamSheet;
  teamB: TeamSheet;
  rules: MatchRules;
  tossWinnerId?: string | null;
  tossDecision?: TossDecision | null;
  umpires?: string[];
  commentators?: string[];
}

export class MatchConfig {
  readonly id: string;
  readonly title: string;
  readonly tournament: string;
  readonly venue: string;
  readonly dateMillis: number;
  readonly teamA: TeamSheet;
  readonly teamB: TeamSheet;
  readonly rules: MatchRules;
  readonly tossWinnerId: string | null;
  readonly tossDecision: TossDecision | null;
  readonly umpires: string[];
  readonly commentators: string[];

  constructor(c: MatchConfigInit) {
    this.id = c.id;
    this.title = c.title;
    this.tournament = c.tournament ?? '';
    this.venue = c.venue ?? '';
    this.dateMillis = c.dateMillis ?? 0;
    this.teamA = c.teamA;
    this.teamB = c.teamB;
    this.rules = c.rules;
    this.tossWinnerId = c.tossWinnerId ?? null;
    this.tossDecision = c.tossDecision ?? null;
    this.umpires = c.umpires ?? [];
    this.commentators = c.commentators ?? [];
    if (this.teamA.id === this.teamB.id) throw new Error('Teams must be different');
    const ids = [...this.teamA.players, ...this.teamB.players].map((p) => p.id);
    if (ids.length !== new Set(ids).size) throw new Error('Player ids must be unique across both teams');
  }

  team(id: string): TeamSheet {
    if (id === this.teamA.id) return this.teamA;
    if (id === this.teamB.id) return this.teamB;
    throw new RuleViolation(`Unknown team ${id}`);
  }

  opponentOf(teamId: string): TeamSheet {
    return teamId === this.teamA.id ? this.teamB : this.teamA;
  }

  teamOfPlayer(playerId: string): TeamSheet | null {
    if (teamPlayer(this.teamA, playerId)) return this.teamA;
    if (teamPlayer(this.teamB, playerId)) return this.teamB;
    return null;
  }

  player(id: string): PlayerRef | undefined {
    return teamPlayer(this.teamA, id) ?? teamPlayer(this.teamB, id);
  }

  /** Team that bats first, derived from the toss. Null when the toss has not been recorded. */
  battingFirstTeamId(): string | null {
    const winner = this.tossWinnerId;
    const decision = this.tossDecision;
    if (winner == null || decision == null) return null;
    return decision === 'BAT' ? winner : this.opponentOf(winner).id;
  }

  tossText(): string | null {
    const winner = this.tossWinnerId;
    const decision = this.tossDecision;
    if (winner == null || decision == null) return null;
    return `${this.team(winner).name} won the toss and chose to ${decision === 'BAT' ? 'bat' : 'bowl'}`;
  }
}

/* ------------------------------------------------------------------ ball input */

export type Extra = 'NONE' | 'WIDE' | 'NO_BALL' | 'BYE' | 'LEG_BYE';
export type NoBallRunsKind = 'BAT' | 'BYE' | 'LEG_BYE';

export type DismissalKind =
  | 'BOWLED'
  | 'CAUGHT'
  | 'LBW'
  | 'STUMPED'
  | 'HIT_WICKET'
  | 'RUN_OUT'
  | 'OBSTRUCTING_FIELD'
  | 'HIT_BALL_TWICE';

export interface DismissalInfoDef {
  label: string;
  bowlerCredited: boolean;
  allowedOnNoBallOrFreeHit: boolean;
  allowedOnWide: boolean;
  nonStrikerCanBeOut: boolean;
}

export const DISMISSALS: Record<DismissalKind, DismissalInfoDef> = {
  BOWLED: { label: 'bowled', bowlerCredited: true, allowedOnNoBallOrFreeHit: false, allowedOnWide: false, nonStrikerCanBeOut: false },
  CAUGHT: { label: 'caught', bowlerCredited: true, allowedOnNoBallOrFreeHit: false, allowedOnWide: false, nonStrikerCanBeOut: false },
  LBW: { label: 'lbw', bowlerCredited: true, allowedOnNoBallOrFreeHit: false, allowedOnWide: false, nonStrikerCanBeOut: false },
  STUMPED: { label: 'stumped', bowlerCredited: true, allowedOnNoBallOrFreeHit: false, allowedOnWide: true, nonStrikerCanBeOut: false },
  HIT_WICKET: { label: 'hit wicket', bowlerCredited: true, allowedOnNoBallOrFreeHit: false, allowedOnWide: true, nonStrikerCanBeOut: false },
  RUN_OUT: { label: 'run out', bowlerCredited: false, allowedOnNoBallOrFreeHit: true, allowedOnWide: true, nonStrikerCanBeOut: true },
  OBSTRUCTING_FIELD: { label: 'obstructing the field', bowlerCredited: false, allowedOnNoBallOrFreeHit: true, allowedOnWide: true, nonStrikerCanBeOut: true },
  HIT_BALL_TWICE: { label: 'hit the ball twice', bowlerCredited: false, allowedOnNoBallOrFreeHit: true, allowedOnWide: false, nonStrikerCanBeOut: false },
};

/** Declaration order of DismissalKind.values() in Kotlin. */
export const DISMISSAL_KINDS: DismissalKind[] = ['BOWLED', 'CAUGHT', 'LBW', 'STUMPED', 'HIT_WICKET', 'RUN_OUT', 'OBSTRUCTING_FIELD', 'HIT_BALL_TWICE'];

export interface WicketInput {
  kind: DismissalKind;
  /** Batter who is out; null means the striker. */
  playerOutId: string | null;
  /** Catcher, stumper or fielder involved in a run out. */
  fielderId: string | null;
}

export interface BallInput {
  extra: Extra;
  /** Runs on this delivery apart from the automatic wide / no-ball penalty. */
  runs: number;
  /** True if [runs] came from a boundary (4 or 6). */
  boundary: boolean;
  noBallKind: NoBallRunsKind;
  wicket: WicketInput | null;
}

export function ballInput(b: Partial<BallInput> = {}): BallInput {
  return {
    extra: b.extra ?? 'NONE',
    runs: b.runs ?? 0,
    boundary: b.boundary ?? false,
    noBallKind: b.noBallKind ?? 'BAT',
    wicket: b.wicket ?? null,
  };
}

export function isLegal(b: BallInput): boolean {
  return b.extra === 'NONE' || b.extra === 'BYE' || b.extra === 'LEG_BYE';
}

export const Ball = {
  runs: (n: number) => ballInput({ runs: n, boundary: n === 4 || n === 6 }),
  dot: () => ballInput(),
  wide: (extraRuns = 0) => ballInput({ extra: 'WIDE', runs: extraRuns, boundary: extraRuns === 4 }),
  noBall: (batRuns = 0) => ballInput({ extra: 'NO_BALL', runs: batRuns, boundary: batRuns === 4 || batRuns === 6 }),
  bye: (n: number) => ballInput({ extra: 'BYE', runs: n, boundary: n === 4 }),
  legBye: (n: number) => ballInput({ extra: 'LEG_BYE', runs: n, boundary: n === 4 }),
  wicket: (kind: DismissalKind, fielderId: string | null = null, playerOutId: string | null = null, runs = 0) =>
    ballInput({ runs, wicket: { kind, playerOutId, fielderId } }),
};

export type LeaveKind = 'RETIRED_HURT' | 'RETIRED_OUT' | 'TIMED_OUT';
export const LEAVE_KINDS: Record<LeaveKind, { label: string; countsAsWicket: boolean }> = {
  RETIRED_HURT: { label: 'retired hurt', countsAsWicket: false },
  RETIRED_OUT: { label: 'retired out', countsAsWicket: true },
  TIMED_OUT: { label: 'timed out', countsAsWicket: true },
};
export const LEAVE_KIND_LIST: LeaveKind[] = ['RETIRED_HURT', 'RETIRED_OUT', 'TIMED_OUT'];

/* ------------------------------------------------------------------ events */

interface Base {
  id: string;
  at: number;
}

export type MatchEvent =
  | (Base & { type: 'StartInnings'; battingTeamId: string; strikerId: string; nonStrikerId: string; bowlerId: string; superOver: boolean })
  | (Base & { type: 'Ball'; input: BallInput })
  | (Base & { type: 'ChangeBowler'; bowlerId: string })
  | (Base & { type: 'NewBatter'; batterId: string })
  | (Base & { type: 'SwapStrike' })
  | (Base & { type: 'Penalty'; teamId: string; runs: number })
  | (Base & { type: 'BatterLeaves'; batterId: string; kind: LeaveKind })
  | (Base & { type: 'EndInnings'; reason: string })
  | (Base & { type: 'ReviseTarget'; overs: number; target: number | null })
  | (Base & { type: 'Abandon'; reason: string })
  | (Base & { type: 'SetPlayerOfMatch'; playerId: string })
  | (Base & { type: 'CommentaryNote'; text: string });

export type EventOf<T extends MatchEvent['type']> = Extract<MatchEvent, { type: T }>;

/** Convenience constructors mirroring the Kotlin data classes. */
export const Ev = {
  startInnings: (id: string, at: number, battingTeamId: string, strikerId: string, nonStrikerId: string, bowlerId: string, superOver = false): MatchEvent =>
    ({ type: 'StartInnings', id, at, battingTeamId, strikerId, nonStrikerId, bowlerId, superOver }),
  ball: (id: string, at: number, input: BallInput): MatchEvent => ({ type: 'Ball', id, at, input }),
  changeBowler: (id: string, at: number, bowlerId: string): MatchEvent => ({ type: 'ChangeBowler', id, at, bowlerId }),
  newBatter: (id: string, at: number, batterId: string): MatchEvent => ({ type: 'NewBatter', id, at, batterId }),
  swapStrike: (id: string, at: number): MatchEvent => ({ type: 'SwapStrike', id, at }),
  penalty: (id: string, at: number, teamId: string, runs: number): MatchEvent => ({ type: 'Penalty', id, at, teamId, runs }),
  batterLeaves: (id: string, at: number, batterId: string, kind: LeaveKind): MatchEvent => ({ type: 'BatterLeaves', id, at, batterId, kind }),
  endInnings: (id: string, at: number, reason: string): MatchEvent => ({ type: 'EndInnings', id, at, reason }),
  reviseTarget: (id: string, at: number, overs: number, target: number | null): MatchEvent => ({ type: 'ReviseTarget', id, at, overs, target }),
  abandon: (id: string, at: number, reason: string): MatchEvent => ({ type: 'Abandon', id, at, reason }),
  setPlayerOfMatch: (id: string, at: number, playerId: string): MatchEvent => ({ type: 'SetPlayerOfMatch', id, at, playerId }),
  commentaryNote: (id: string, at: number, text: string): MatchEvent => ({ type: 'CommentaryNote', id, at, text }),
};
