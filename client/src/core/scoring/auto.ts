/*
 * Score-only teams (entered without players). The match still runs through the full rules engine
 * with numbered placeholder players; this module makes the player choices for those teams so the
 * scorer only enters what happened on each ball. It never creates runs, wickets or extras — only
 * "who bats next / who bowls next" for teams whose players are anonymous.
 */
import { Ev, playerRef, type MatchConfig, type MatchEvent, type PlayerRef, type TeamSheet } from './model';
import { AUTO_EVENT_PREFIX, MatchEngine } from './engine';
import type { MatchState } from './state';

export const DEFAULT_SCORE_ONLY_PLAYERS = 11;

/** Placeholder players for a score-only team (ids unique per team). */
export function scoreOnlyPlayers(teamId: string, count = DEFAULT_SCORE_ONLY_PLAYERS): PlayerRef[] {
  const n = Math.max(2, Math.min(15, Math.trunc(count)));
  return Array.from({ length: n }, (_, i) => playerRef({ id: `${teamId}~p${i + 1}`, name: `Player ${i + 1}`, jersey: i + 1 }));
}

const autoId = () => `${AUTO_EVENT_PREFIX}${MatchEngine.newId()}`;

function bowlingTeam(cfg: MatchConfig, battingTeamId: string): TeamSheet { return cfg.opponentOf(battingTeamId); }

/** Opening pair for a score-only batting side. */
export function autoOpeners(team: TeamSheet): [string, string] | null {
  return team.players.length >= 2 ? [team.players[0].id, team.players[1].id] : null;
}

/** Next batter for a score-only side: the first player who has not batted (or a retired-hurt player returning). */
export function autoNextBatter(state: MatchState): string | null {
  const inn = state.activeInnings;
  if (!inn) return null;
  const team = state.config.team(inn.battingTeamId);
  const fresh = team.players.find((p) => !inn.batters.get(p.id) && p.id !== inn.strikerId && p.id !== inn.nonStrikerId);
  if (fresh) return fresh.id;
  const returning = team.players.find((p) => inn.batters.get(p.id)?.retiredHurt && p.id !== inn.strikerId && p.id !== inn.nonStrikerId);
  return returning?.id ?? null;
}

/** Bowler for a score-only side: a legal choice that has bowled the fewest balls (spreads the overs). */
export function autoBowler(state: MatchState, accepts: (bowlerId: string) => boolean): string | null {
  const inn = state.activeInnings;
  const teamId = inn ? inn.bowlingTeamId : null;
  if (!teamId) return null;
  const team = state.config.team(teamId);
  const balls = (id: string) => inn?.bowlers.get(id)?.legalBalls ?? 0;
  const candidates = [...team.players].sort((a, b) => balls(a.id) - balls(b.id));
  return candidates.find((p) => accepts(p.id))?.id ?? null;
}

/**
 * The automatic event the camera phone should apply now, if the match is waiting for a player
 * choice that belongs to a score-only team. Null when the scorer has to decide.
 */
export function autoEvent(engine: MatchEngine, now = Date.now()): MatchEvent | null {
  const s = engine.state;
  const inn = s.activeInnings;
  if (!inn) return null;
  if (s.pending === 'SELECT_BATTER' && s.config.team(inn.battingTeamId).scoreOnly) {
    const id = autoNextBatter(s);
    return id ? Ev.newBatter(autoId(), now, id) : null;
  }
  if (s.pending === 'SELECT_BOWLER' && s.config.team(inn.bowlingTeamId).scoreOnly) {
    const id = autoBowler(s, (pid) => engine.wouldAccept(Ev.changeBowler('probe', now, pid)) == null);
    return id ? Ev.changeBowler(autoId(), now, id) : null;
  }
  return null;
}

/** Applies automatic choices until the scorer is needed again. Returns how many were applied. */
export function applyAutoEvents(engine: MatchEngine, now = Date.now()): number {
  let n = 0;
  for (let ev = autoEvent(engine, now); ev && n < 4; ev = autoEvent(engine, now)) {
    if (engine.apply(ev).kind !== 'Applied') break;
    n++;
  }
  return n;
}

/** Fills the player choices of a Start-innings event for score-only sides (null = scorer must choose). */
export function autoStartChoices(state: MatchState, battingTeamId: string, accepts: (striker: string, nonStriker: string, bowler: string) => boolean):
  { striker: string | null; nonStriker: string | null; bowler: string | null } {
  const cfg = state.config;
  const bat = cfg.team(battingTeamId);
  const bowl = bowlingTeam(cfg, battingTeamId);
  const openers = bat.scoreOnly ? autoOpeners(bat) : null;
  let bowler: string | null = null;
  if (bowl.scoreOnly) {
    const [s, n] = openers ?? [bat.players[0]?.id, bat.players[1]?.id];
    bowler = bowl.players.find((p) => !s || !n || accepts(s, n, p.id))?.id ?? null;
  }
  return { striker: openers?.[0] ?? null, nonStriker: openers?.[1] ?? null, bowler };
}

export const isAutoEventId = (id: string) => id.startsWith(AUTO_EVENT_PREFIX);
