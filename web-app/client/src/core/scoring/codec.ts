/*
 * JSON encoding for match configs and events (port of Codec.kt). The format is identical to the
 * Android app, so `.pcmatch.json` files, backups and two-phone snapshots move freely between them.
 * Decoding validates every field: files and sync frames come from outside and are untrusted.
 */
import { DISMISSAL_KINDS, LEAVE_KIND_LIST, MatchConfig, PLAYER_ROLES, matchRules } from './model';
import type { BallInput, Extra, MatchEvent, NoBallRunsKind, PlayerRef, TeamSheet, TossDecision } from './model';

export class CodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CodecError';
  }
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function obj(o: Obj, k: string): Obj {
  const v = o[k];
  if (!isObj(v)) throw new CodecError(`Missing object '${k}'`);
  return v;
}
function objOrNull(o: Obj, k: string): Obj | null {
  const v = o[k];
  return isObj(v) ? v : null;
}
function str(o: Obj, k: string): string {
  const v = o[k];
  if (typeof v !== 'string') throw new CodecError(`Missing string '${k}'`);
  return v;
}
function strOrNull(o: Obj, k: string): string | null {
  const v = o[k];
  return typeof v === 'string' ? v : null;
}
function num(o: Obj, k: string): number {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new CodecError(`Missing number '${k}'`);
  return Math.trunc(v);
}
function numOrNull(o: Obj, k: string): number | null {
  const v = o[k];
  return typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : null;
}
function bool(o: Obj, k: string, def = false): boolean {
  const v = o[k];
  return typeof v === 'boolean' ? v : def;
}
function arr(o: Obj, k: string): unknown[] {
  const v = o[k];
  return Array.isArray(v) ? v : [];
}
function oneOf<T extends string>(v: string, allowed: readonly T[], what: string): T {
  if (!(allowed as readonly string[]).includes(v)) throw new CodecError(`Unknown ${what} '${v}'`);
  return v as T;
}

const EXTRAS: Extra[] = ['NONE', 'WIDE', 'NO_BALL', 'BYE', 'LEG_BYE'];
const NB_KINDS: NoBallRunsKind[] = ['BAT', 'BYE', 'LEG_BYE'];
const TOSS: TossDecision[] = ['BAT', 'BOWL'];

/* ------------------------------------------------------------------ config */

export function encodeTeam(t: TeamSheet): Obj {
  return {
    id: t.id,
    name: t.name,
    shortName: t.shortName,
    primaryColor: t.primaryColor,
    secondaryColor: t.secondaryColor,
    logoPath: t.logoPath,
    ...(t.scoreOnly ? { scoreOnly: true } : {}),
    players: t.players.map((p) => ({
      id: p.id,
      name: p.name,
      shortName: p.shortName,
      jersey: p.jersey,
      role: p.role,
      captain: p.isCaptain,
      keeper: p.isWicketKeeper,
    })),
  };
}

export function decodeTeam(o: Obj): TeamSheet {
  return {
    id: str(o, 'id'),
    name: str(o, 'name'),
    shortName: str(o, 'shortName'),
    primaryColor: numOrNull(o, 'primaryColor') ?? 0xff1565c0,
    secondaryColor: numOrNull(o, 'secondaryColor') ?? 0xffffffff,
    logoPath: strOrNull(o, 'logoPath'),
    scoreOnly: bool(o, 'scoreOnly'),
    players: arr(o, 'players').map((v): PlayerRef => {
      if (!isObj(v)) throw new CodecError('Bad player');
      const role = strOrNull(v, 'role');
      return {
        id: str(v, 'id'),
        name: str(v, 'name'),
        shortName: strOrNull(v, 'shortName') ?? str(v, 'name'),
        jersey: numOrNull(v, 'jersey'),
        role: role != null && (PLAYER_ROLES as string[]).includes(role) ? (role as PlayerRef['role']) : 'BATTER',
        isCaptain: bool(v, 'captain'),
        isWicketKeeper: bool(v, 'keeper'),
      };
    }),
  };
}

export function encodeConfig(c: MatchConfig): Obj {
  const r = c.rules;
  return {
    id: c.id,
    title: c.title,
    tournament: c.tournament,
    venue: c.venue,
    dateMillis: c.dateMillis,
    teamA: encodeTeam(c.teamA),
    teamB: encodeTeam(c.teamB),
    rules: {
      oversPerInnings: r.oversPerInnings,
      ballsPerOver: r.ballsPerOver,
      inningsPerSide: r.inningsPerSide,
      lastManStands: r.lastManStands,
      maxOversPerBowler: r.maxOversPerBowler,
      wideRuns: r.wideRuns,
      noBallRuns: r.noBallRuns,
      freeHitOnNoBall: r.freeHitOnNoBall,
    },
    tossWinnerId: c.tossWinnerId,
    tossDecision: c.tossDecision,
    umpires: c.umpires,
    commentators: c.commentators,
  };
}

export function decodeConfig(o: Obj): MatchConfig {
  const r = obj(o, 'rules');
  const toss = strOrNull(o, 'tossDecision');
  try {
    return new MatchConfig({
      id: str(o, 'id'),
      title: str(o, 'title'),
      tournament: strOrNull(o, 'tournament') ?? '',
      venue: strOrNull(o, 'venue') ?? '',
      dateMillis: numOrNull(o, 'dateMillis') ?? 0,
      teamA: decodeTeam(obj(o, 'teamA')),
      teamB: decodeTeam(obj(o, 'teamB')),
      rules: matchRules({
        oversPerInnings: num(r, 'oversPerInnings'),
        ballsPerOver: numOrNull(r, 'ballsPerOver') ?? 6,
        inningsPerSide: numOrNull(r, 'inningsPerSide') ?? 1,
        lastManStands: bool(r, 'lastManStands'),
        maxOversPerBowler: numOrNull(r, 'maxOversPerBowler'),
        wideRuns: numOrNull(r, 'wideRuns') ?? 1,
        noBallRuns: numOrNull(r, 'noBallRuns') ?? 1,
        freeHitOnNoBall: bool(r, 'freeHitOnNoBall', true),
      }),
      tossWinnerId: strOrNull(o, 'tossWinnerId'),
      tossDecision: toss != null ? oneOf(toss, TOSS, 'toss decision') : null,
      umpires: arr(o, 'umpires').filter((v): v is string => typeof v === 'string'),
      commentators: arr(o, 'commentators').filter((v): v is string => typeof v === 'string'),
    });
  } catch (e) {
    if (e instanceof CodecError) throw e;
    throw new CodecError(e instanceof Error ? e.message : String(e));
  }
}

/* ------------------------------------------------------------------ events */

export function encodeEvent(e: MatchEvent): Obj {
  const base: Obj = { id: e.id, at: e.at };
  switch (e.type) {
    case 'StartInnings':
      return { ...base, type: 'start_innings', batting: e.battingTeamId, striker: e.strikerId, nonStriker: e.nonStrikerId, bowler: e.bowlerId, superOver: e.superOver };
    case 'Ball': {
      const i = e.input;
      const o: Obj = { ...base, type: 'ball', extra: i.extra, runs: i.runs, boundary: i.boundary, nbKind: i.noBallKind };
      if (i.wicket) o.wicket = { kind: i.wicket.kind, out: i.wicket.playerOutId, fielder: i.wicket.fielderId };
      return o;
    }
    case 'ChangeBowler':
      return { ...base, type: 'bowler', bowler: e.bowlerId };
    case 'NewBatter':
      return { ...base, type: 'batter', batter: e.batterId };
    case 'SwapStrike':
      return { ...base, type: 'swap' };
    case 'Penalty':
      return { ...base, type: 'penalty', team: e.teamId, runs: e.runs };
    case 'BatterLeaves':
      return { ...base, type: 'leaves', batter: e.batterId, kind: e.kind };
    case 'EndInnings':
      return { ...base, type: 'end_innings', reason: e.reason };
    case 'ReviseTarget':
      return { ...base, type: 'revise', overs: e.overs, target: e.target };
    case 'Abandon':
      return { ...base, type: 'abandon', reason: e.reason };
    case 'SetPlayerOfMatch':
      return { ...base, type: 'pom', player: e.playerId };
    case 'CommentaryNote':
      return { ...base, type: 'note', text: e.text };
  }
}

export function decodeEvent(o: unknown): MatchEvent {
  if (!isObj(o)) throw new CodecError('Event is not an object');
  const id = str(o, 'id');
  if (id.length === 0 || id.length > 128) throw new CodecError('Bad event id');
  const at = numOrNull(o, 'at') ?? 0;
  const t = str(o, 'type');
  switch (t) {
    case 'start_innings':
      return { type: 'StartInnings', id, at, battingTeamId: str(o, 'batting'), strikerId: str(o, 'striker'), nonStrikerId: str(o, 'nonStriker'), bowlerId: str(o, 'bowler'), superOver: bool(o, 'superOver') };
    case 'ball': {
      const w = objOrNull(o, 'wicket');
      const nb = strOrNull(o, 'nbKind');
      const input: BallInput = {
        extra: oneOf(str(o, 'extra'), EXTRAS, 'extra'),
        runs: num(o, 'runs'),
        boundary: bool(o, 'boundary'),
        noBallKind: nb != null ? oneOf(nb, NB_KINDS, 'no-ball kind') : 'BAT',
        wicket: w ? { kind: oneOf(str(w, 'kind'), DISMISSAL_KINDS, 'dismissal'), playerOutId: strOrNull(w, 'out'), fielderId: strOrNull(w, 'fielder') } : null,
      };
      return { type: 'Ball', id, at, input };
    }
    case 'bowler':
      return { type: 'ChangeBowler', id, at, bowlerId: str(o, 'bowler') };
    case 'batter':
      return { type: 'NewBatter', id, at, batterId: str(o, 'batter') };
    case 'swap':
      return { type: 'SwapStrike', id, at };
    case 'penalty':
      return { type: 'Penalty', id, at, teamId: str(o, 'team'), runs: num(o, 'runs') };
    case 'leaves':
      return { type: 'BatterLeaves', id, at, batterId: str(o, 'batter'), kind: oneOf(str(o, 'kind'), LEAVE_KIND_LIST, 'retirement') };
    case 'end_innings':
      return { type: 'EndInnings', id, at, reason: str(o, 'reason').slice(0, 200) };
    case 'revise':
      return { type: 'ReviseTarget', id, at, overs: num(o, 'overs'), target: numOrNull(o, 'target') };
    case 'abandon':
      return { type: 'Abandon', id, at, reason: str(o, 'reason').slice(0, 200) };
    case 'pom':
      return { type: 'SetPlayerOfMatch', id, at, playerId: str(o, 'player') };
    case 'note':
      return { type: 'CommentaryNote', id, at, text: str(o, 'text') };
    default:
      throw new CodecError(`Unknown event type '${t}'`);
  }
}

export function encodeMatch(config: MatchConfig, events: readonly MatchEvent[]): string {
  return JSON.stringify({ format: 'pocket-cricket-match', version: 1, config: encodeConfig(config), events: events.map(encodeEvent) });
}

export function decodeMatch(text: string): { config: MatchConfig; events: MatchEvent[] } {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    throw new CodecError('Not a valid JSON file');
  }
  if (!isObj(o) || o.format !== 'pocket-cricket-match') throw new CodecError('Not a Pocket Cricket match file');
  return { config: decodeConfig(obj(o, 'config')), events: arr(o, 'events').map(decodeEvent) };
}
