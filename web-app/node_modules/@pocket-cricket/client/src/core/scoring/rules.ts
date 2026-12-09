/*
 * The rules engine — line-by-line port of Rules.kt. `reduce` applies one event to a MatchState
 * that was built by replaying every earlier event. Any illegal event throws RuleViolation and the
 * caller discards the partially-updated state (the engine always replays into fresh objects).
 */
import { DISMISSALS, LEAVE_KINDS, RuleViolation, isLegal, teamPlayer } from './model';
import type { BallInput, EventOf, MatchEvent } from './model';
import {
  BallRecord,
  BatterStats,
  BowlerStats,
  DismissalInfo,
  FallOfWicket,
  InningsState,
  MatchResult,
  MatchState,
  OverSummary,
  Partnership,
  highlight,
} from './state';
import type { Highlight, ResultType } from './state';
import { Commentary } from './commentary';

function getValue<K, V>(m: Map<K, V>, k: K): V {
  const v = m.get(k);
  if (v === undefined) throw new Error(`Key ${String(k)} is missing in the map.`);
  return v;
}

function getOrPut<K, V>(m: Map<K, V>, k: K, make: () => V): V {
  let v = m.get(k);
  if (v === undefined) {
    v = make();
    m.set(k, v);
  }
  return v;
}

export function reduce(s: MatchState, e: MatchEvent): void {
  s.lastHighlights = [];
  switch (e.type) {
    case 'StartInnings':
      startInnings(s, e);
      break;
    case 'Ball':
      ball(s, e);
      break;
    case 'ChangeBowler':
      changeBowler(s, e);
      break;
    case 'NewBatter':
      newBatter(s, e);
      break;
    case 'SwapStrike':
      swapStrike(s);
      break;
    case 'Penalty':
      penalty(s, e);
      break;
    case 'BatterLeaves':
      batterLeaves(s, e);
      break;
    case 'EndInnings': {
      const inn = s.activeInnings;
      if (!inn) throw new RuleViolation('No innings in progress');
      closeInnings(s, inn, e.reason, e.id);
      break;
    }
    case 'ReviseTarget':
      reviseTarget(s, e);
      break;
    case 'Abandon': {
      if (s.status === 'COMPLETED') throw new RuleViolation('Match already completed');
      const a = s.activeInnings;
      if (a) {
        a.completed = true;
        a.endReason = 'Abandoned';
      }
      s.status = 'ABANDONED';
      s.pending = 'MATCH_COMPLETE';
      s.result = new MatchResult('NO_RESULT', null, 0, 0, `No result (${e.reason})`);
      s.commentary.push({ eventId: e.id, overText: s.current?.oversText ?? '', text: `Match abandoned: ${e.reason}`, kind: 'INNINGS' });
      break;
    }
    case 'SetPlayerOfMatch':
      if (!s.config.player(e.playerId)) throw new RuleViolation('Unknown player');
      s.playerOfMatchId = e.playerId;
      break;
    case 'CommentaryNote':
      if (e.text.trim() === '') throw new RuleViolation('Commentary text is empty');
      s.commentary.push({ eventId: e.id, overText: s.current?.oversText ?? '', text: e.text.slice(0, 500), kind: 'NOTE' });
      break;
  }
  s.lastEventId = e.id;
  s.eventCount++;
  updatePending(s);
}

/* ---------------------------------------------------------------- innings lifecycle */

function startInnings(s: MatchState, e: EventOf<'StartInnings'>): void {
  if (s.activeInnings) throw new RuleViolation('An innings is already in progress');
  if (s.status === 'ABANDONED') throw new RuleViolation('Match was abandoned');
  const rules = s.config.rules;
  const batting = s.config.team(e.battingTeamId);
  const bowling = s.config.opponentOf(e.battingTeamId);

  const regular = s.innings.filter((i) => !i.isSuperOver);
  if (e.superOver) {
    const last = s.current;
    const secondHalf = last?.isSuperOver === true && s.innings.filter((i) => i.isSuperOver).length % 2 === 1;
    if (!s.isTiedAwaitingSuperOver() && !secondHalf) throw new RuleViolation('A super over can only be played after a tie');
    const expected = s.nextBattingTeamId();
    if (expected != null && expected !== e.battingTeamId) throw new RuleViolation(`${s.config.team(expected).name} should bat in this super over`);
  } else {
    if (s.status === 'COMPLETED') throw new RuleViolation('Match is already completed');
    if (regular.length >= rules.inningsPerSide * 2) throw new RuleViolation('All innings have been played');
    const expected = s.nextBattingTeamId();
    if (regular.length > 0 && expected != null && expected !== e.battingTeamId)
      throw new RuleViolation(`${s.config.team(expected).name} should bat in this innings`);
  }

  for (const id of [e.strikerId, e.nonStrikerId]) {
    if (!teamPlayer(batting, id)) throw new RuleViolation(`Batter is not in ${batting.name}'s playing XI`);
  }
  if (e.strikerId === e.nonStrikerId) throw new RuleViolation('Striker and non-striker must be different');
  if (!teamPlayer(bowling, e.bowlerId)) throw new RuleViolation(`Bowler is not in ${bowling.name}'s playing XI`);

  const maxWickets = e.superOver ? 2 : rules.lastManStands ? batting.players.length : batting.players.length - 1;
  const overs = e.superOver ? 1 : s.pendingOversOverride ?? rules.oversPerInnings;
  s.pendingOversOverride = null;
  const inn = new InningsState(s.innings.length, batting.id, bowling.id, e.superOver, overs, Math.max(1, maxWickets), rules.ballsPerOver);
  inn.target = computeTarget(s, inn);
  if (s.pendingTargetOverride != null) {
    inn.revisedTarget = s.pendingTargetOverride;
    inn.target = s.pendingTargetOverride;
  }
  s.pendingTargetOverride = null;
  s.innings.push(inn);
  if (e.superOver) s.result = null;
  s.status = 'IN_PROGRESS';

  const p = s.pendingPenalties.get(batting.id);
  if (p !== undefined) {
    s.pendingPenalties.delete(batting.id);
    inn.runs += p;
    inn.extras.penalties += p;
  }

  inn.batters.set(e.strikerId, new BatterStats(e.strikerId, 1));
  inn.batters.set(e.nonStrikerId, new BatterStats(e.nonStrikerId, 2));
  inn.strikerId = e.strikerId;
  inn.nonStrikerId = e.nonStrikerId;
  inn.partnerships.push(new Partnership(1, e.strikerId, e.nonStrikerId));
  inn.bowlerId = e.bowlerId;
  getOrPut(inn.bowlers, e.bowlerId, () => new BowlerStats(e.bowlerId));

  const label = e.superOver ? 'Super over' : `Innings ${regular.length + 1}`;
  const tgt = inn.target != null ? ` — target ${inn.target}` : '';
  s.commentary.push({ eventId: e.id, overText: '0.0', text: `${label}: ${batting.name} to bat${tgt}`, kind: 'INNINGS' });
}

/** Runs needed to win for the innings about to start; null when it is not a chase. */
function computeTarget(s: MatchState, inn: InningsState): number | null {
  const rules = s.config.rules;
  if (inn.isSuperOver) {
    const so = s.innings.filter((i) => i.isSuperOver);
    return so.length % 2 === 1 ? so[so.length - 1].runs + 1 : null;
  }
  const regularCount = s.innings.filter((i) => !i.isSuperOver).length;
  const isLast = regularCount === rules.inningsPerSide * 2 - 1;
  if (!isLast) return null;
  const opp = s.teamTotal(inn.bowlingTeamId);
  const own = s.teamTotal(inn.battingTeamId);
  return Math.max(1, opp - own + 1);
}

function closeInnings(s: MatchState, inn: InningsState, reason: string, eventId: string): void {
  if (inn.completed) return;
  inn.completed = true;
  inn.endReason = reason;
  inn.bowlerId = null;
  const cp = inn.currentPartnership;
  if (cp) cp.ended = true;
  // Close a partially-bowled over for display purposes.
  const lastOver = inn.overs[inn.overs.length - 1];
  if (lastOver && !lastOver.completed) lastOver.completed = true;
  const team = s.config.team(inn.battingTeamId);
  s.commentary.push({
    eventId,
    overText: inn.oversText,
    text: `End of innings: ${team.name} ${inn.runs}/${inn.wickets} in ${inn.oversText} overs (${reason})`,
    kind: 'INNINGS',
  });
  decideResult(s, inn);
  s.lastHighlights = [
    ...s.lastHighlights,
    highlight(
      s.status === 'COMPLETED' && s.result?.winnerTeamId != null ? 'MATCH_WON' : 'INNINGS_BREAK',
      null,
      s.result?.text ?? `${team.shortName} ${inn.runs}/${inn.wickets}`,
    ),
  ];
}

function decideResult(s: MatchState, closed: InningsState): void {
  const cfg = s.config;
  const rules = cfg.rules;
  if (closed.isSuperOver) {
    const so = s.innings.filter((i) => i.isSuperOver);
    if (so.length % 2 === 0) {
      const first = so[so.length - 2];
      const second = so[so.length - 1];
      if (second.runs > first.runs) finish(s, 'WIN_SUPER_OVER', second.battingTeamId, 0, 0, `${cfg.team(second.battingTeamId).name} won the super over`);
      else if (second.runs < first.runs) finish(s, 'WIN_SUPER_OVER', first.battingTeamId, 0, 0, `${cfg.team(first.battingTeamId).name} won the super over`);
      else finish(s, 'TIE', null, 0, 0, 'Super over tied');
    } else s.status = 'INNINGS_BREAK';
    return;
  }

  const regular = s.innings.filter((i) => !i.isSuperOver);
  const total = rules.inningsPerSide * 2;
  const chasing = regular.length === total;

  // Two-innings matches: innings victory once the side batting third is out still trailing.
  if (rules.inningsPerSide === 2 && regular.length === 3) {
    const third = regular[2];
    const lead = s.teamTotal(third.bowlingTeamId) - s.teamTotal(third.battingTeamId);
    if (third.wickets >= third.maxWickets && lead > 0) {
      finish(s, 'WIN_BY_INNINGS', third.bowlingTeamId, lead, 0, `${cfg.team(third.bowlingTeamId).name} won by an innings and ${lead} runs`);
      return;
    }
  }

  if (!chasing) {
    s.status = 'INNINGS_BREAK';
    return;
  }

  const last = regular[regular.length - 1];
  const target = last.target;
  if (target == null) return;
  const battingSecond = cfg.team(last.battingTeamId);
  const battingFirst = cfg.team(last.bowlingTeamId);
  if (last.runs >= target) {
    const wicketsLeft = last.maxWickets - last.wickets;
    const ballsLeft = last.ballsRemaining;
    const ballsText = rules.inningsPerSide === 1 && ballsLeft > 0 ? ` (${ballsLeft} balls left)` : '';
    finish(s, 'WIN_BY_WICKETS', battingSecond.id, wicketsLeft, ballsLeft,
      `${battingSecond.name} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}${ballsText}`);
  } else if (last.runs === target - 1 && (last.wickets >= last.maxWickets || last.ballsRemaining === 0)) {
    finish(s, 'TIE', null, 0, 0, 'Match tied');
  } else if (last.wickets >= last.maxWickets || last.ballsRemaining === 0 || rules.inningsPerSide === 1) {
    const margin = target - 1 - last.runs;
    if (margin === 0) finish(s, 'TIE', null, 0, 0, 'Match tied');
    else finish(s, 'WIN_BY_RUNS', battingFirst.id, margin, 0, `${battingFirst.name} won by ${margin} run${margin === 1 ? '' : 's'}`);
  } else {
    finish(s, 'DRAW', null, 0, 0, 'Match drawn');
  }
}

function finish(s: MatchState, type: ResultType, winner: string | null, margin: number, balls: number, text: string): void {
  s.result = new MatchResult(type, winner, margin, balls, text);
  s.status = 'COMPLETED';
}

/* ---------------------------------------------------------------- deliveries */

function ball(s: MatchState, e: EventOf<'Ball'>): void {
  const inn = s.activeInnings;
  if (!inn) throw new RuleViolation('No innings in progress');
  const cfg = s.config;
  const rules = cfg.rules;
  const input = e.input;
  const striker = inn.strikerId;
  if (striker == null) throw new RuleViolation('Select the next batter first');
  const nonStriker = inn.nonStrikerId;
  if (nonStriker == null && !(rules.lastManStands && inn.wickets === inn.maxWickets - 1)) throw new RuleViolation('Select the next batter first');
  const bowlerId = inn.bowlerId;
  if (bowlerId == null) throw new RuleViolation('Select the bowler for this over');

  validate(inn, input, striker, nonStriker);

  const freeHit = inn.freeHitNext;
  const legal = isLegal(input);
  const batterRuns = input.extra === 'NONE' ? input.runs : input.extra === 'NO_BALL' ? (input.noBallKind === 'BAT' ? input.runs : 0) : 0;
  let extraRuns: number;
  switch (input.extra) {
    case 'NONE':
      extraRuns = 0;
      break;
    case 'WIDE':
      extraRuns = rules.wideRuns + input.runs;
      break;
    case 'NO_BALL':
      extraRuns = rules.noBallRuns + (input.noBallKind === 'BAT' ? 0 : input.runs);
      break;
    default:
      extraRuns = input.runs;
  }
  const total = batterRuns + extraRuns;

  // Team
  inn.runs += total;
  switch (input.extra) {
    case 'WIDE':
      inn.extras.wides += extraRuns;
      break;
    case 'NO_BALL':
      inn.extras.noBalls += rules.noBallRuns;
      if (input.noBallKind === 'BYE') inn.extras.byes += input.runs;
      else if (input.noBallKind === 'LEG_BYE') inn.extras.legByes += input.runs;
      break;
    case 'BYE':
      inn.extras.byes += input.runs;
      break;
    case 'LEG_BYE':
      inn.extras.legByes += input.runs;
      break;
    default:
      break;
  }

  // Batter
  const sb = getValue(inn.batters, striker);
  if (input.extra !== 'WIDE') sb.balls += 1;
  sb.runs += batterRuns;
  if (input.boundary && batterRuns === 4) sb.fours++;
  if (input.boundary && batterRuns === 6) sb.sixes++;
  if (input.extra !== 'WIDE' && batterRuns === 0) sb.dots++;
  const beforeRuns = sb.runs - batterRuns;

  // Bowler
  const bw = getOrPut(inn.bowlers, bowlerId, () => new BowlerStats(bowlerId));
  const bowlerCharged = batterRuns + (input.extra === 'WIDE' ? extraRuns : input.extra === 'NO_BALL' ? rules.noBallRuns : 0);
  bw.runsConceded += bowlerCharged;
  if (legal) bw.legalBalls++;
  if (input.extra === 'WIDE') bw.wides++;
  if (input.extra === 'NO_BALL') bw.noBalls++;
  if (legal && bowlerCharged === 0) bw.dots++;
  if (input.boundary && batterRuns === 4) bw.foursConceded++;
  if (input.boundary && batterRuns === 6) bw.sixesConceded++;

  // Over bookkeeping
  const overIndex = Math.trunc(inn.legalBalls / rules.ballsPerOver);
  let over = inn.overs[inn.overs.length - 1];
  if (!over || over.completed) {
    over = new OverSummary(overIndex, bowlerId);
    inn.overs.push(over);
  }
  over.bowlerIds.add(bowlerId);
  if (legal) {
    inn.legalBalls++;
    over.legalBalls++;
  }
  over.runs += total;
  over.bowlerRuns += bowlerCharged;

  // Partnership
  const p = inn.currentPartnership;
  if (p) {
    p.runs += total;
    if (legal) p.balls++;
    if (striker === p.batter1Id) p.batter1Runs += batterRuns;
    else if (striker === p.batter2Id) p.batter2Runs += batterRuns;
  }

  // Strike rotation from runs physically completed
  const runsRan = input.boundary ? 0 : input.runs;
  if (runsRan % 2 === 1 && inn.nonStrikerId != null) swap(inn);

  // Wicket
  let outId: string | null = null;
  const w = input.wicket;
  if (w) {
    const def = DISMISSALS[w.kind];
    outId = w.playerOutId ?? striker;
    const bs = getValue(inn.batters, outId);
    bs.dismissal = new DismissalInfo(def.label, def.bowlerCredited ? bowlerId : null, w.fielderId, true);
    inn.wickets++;
    over.wickets++;
    if (def.bowlerCredited) bw.wickets++;
    inn.fallOfWickets.push(new FallOfWicket(inn.wickets, inn.runs, inn.legalBalls, outId));
    const cp = inn.currentPartnership;
    if (cp) cp.ended = true;
    if (inn.strikerId === outId) inn.strikerId = null;
    if (inn.nonStrikerId === outId) inn.nonStrikerId = null;
  }

  // Free hit carries over wides and further no-balls.
  inn.freeHitNext = (input.extra === 'NO_BALL' && rules.freeHitOnNoBall) || (freeHit && !legal);

  const record = new BallRecord(e.id, overIndex, over.legalBalls, bowlerId, striker, nonStriker, input, batterRuns, extraRuns, freeHit, outId, inn.runs, inn.wickets);
  inn.balls.push(record);
  over.balls.push(record);

  // Highlights + commentary
  const hl: Highlight[] = [];
  if (input.boundary && batterRuns === 6) hl.push(highlight('SIX', striker));
  else if (input.boundary && batterRuns === 4) hl.push(highlight('FOUR', striker));
  if (outId != null && w) hl.push(highlight('WICKET', outId, DISMISSALS[w.kind].label));
  if (input.extra === 'NO_BALL') hl.push(highlight('NO_BALL'));
  if (input.extra === 'WIDE') hl.push(highlight('WIDE'));
  if (inn.freeHitNext && rules.freeHitOnNoBall) hl.push(highlight('FREE_HIT'));
  if (beforeRuns < 100 && sb.runs >= 100) hl.push(highlight('HUNDRED', striker));
  else if (beforeRuns < 50 && sb.runs >= 50) hl.push(highlight('FIFTY', striker));
  if (w && DISMISSALS[w.kind].bowlerCredited && isHatTrick(inn, bowlerId)) hl.push(highlight('HAT_TRICK', bowlerId));
  if (w && DISMISSALS[w.kind].bowlerCredited && bw.wickets === 5) hl.push(highlight('FIVE_WICKETS', bowlerId));

  s.commentary.push(Commentary.forBall(cfg, record, inn, rules.ballsPerOver));
  for (const h of hl) {
    if (h.type === 'FIFTY' || h.type === 'HUNDRED' || h.type === 'HAT_TRICK') {
      s.commentary.push({ eventId: e.id, overText: record.overBallText(rules.ballsPerOver), text: Commentary.milestone(cfg, h, inn), kind: 'MILESTONE' });
    }
  }

  // End of over
  const overDone = legal && inn.legalBalls % rules.ballsPerOver === 0;
  if (overDone) {
    over.completed = true;
    if (over.legalBalls === rules.ballsPerOver && over.bowlerIds.size === 1 && over.bowlerRuns === 0) {
      over.maiden = true;
      bw.maidens++;
    }
    if (inn.nonStrikerId != null || inn.strikerId != null) swap(inn);
    inn.lastOverBowlerId = bowlerId;
    inn.bowlerId = null;
    hl.push(highlight('END_OF_OVER', bowlerId));
    s.commentary.push(Commentary.endOfOver(cfg, over, inn));
  }
  s.lastHighlights = hl;

  // Innings end checks
  const target = inn.target;
  if (target != null && inn.runs >= target) closeInnings(s, inn, 'Target reached', e.id);
  else if (inn.wickets >= inn.maxWickets) closeInnings(s, inn, 'All out', e.id);
  else if (inn.legalBalls >= inn.maxBalls) closeInnings(s, inn, 'Overs completed', e.id);
  normalizeLastMan(s, inn);
}

/** Last-man-stands: the lone remaining batter always takes strike. */
function normalizeLastMan(s: MatchState, inn: InningsState): void {
  if (!s.config.rules.lastManStands || inn.completed || inn.wickets !== inn.maxWickets - 1) return;
  if (inn.strikerId == null && inn.nonStrikerId != null) {
    inn.strikerId = inn.nonStrikerId;
    inn.nonStrikerId = null;
  }
}

function validate(inn: InningsState, input: BallInput, striker: string, nonStriker: string | null): void {
  if (!Number.isInteger(input.runs) || input.runs < 0 || input.runs > 7) throw new RuleViolation('Runs on a ball must be between 0 and 7');
  if (input.boundary) {
    let ok: boolean;
    switch (input.extra) {
      case 'NONE':
        ok = input.runs === 4 || input.runs === 6;
        break;
      case 'NO_BALL':
        ok = input.noBallKind === 'BAT' ? input.runs === 4 || input.runs === 6 : input.runs === 4;
        break;
      default:
        ok = input.runs === 4;
    }
    if (!ok) throw new RuleViolation('A boundary must be 4 (or 6 off the bat)');
  }
  if ((input.extra === 'BYE' || input.extra === 'LEG_BYE') && input.runs === 0 && input.wicket == null)
    throw new RuleViolation('Byes and leg byes need at least one run');
  const w = input.wicket;
  if (!w) return;
  const def = DISMISSALS[w.kind];
  if (!def) throw new RuleViolation('Unknown dismissal');
  const outId = w.playerOutId ?? striker;
  if (outId !== striker && outId !== nonStriker) throw new RuleViolation('Only a batter at the crease can be dismissed');
  if (outId !== striker && !def.nonStrikerCanBeOut) throw new RuleViolation(`The non-striker cannot be ${def.label}`);
  const restricted = input.extra === 'NO_BALL' || inn.freeHitNext;
  if (restricted && !def.allowedOnNoBallOrFreeHit)
    throw new RuleViolation(`A batter cannot be ${def.label} off a ${input.extra === 'NO_BALL' ? 'no-ball' : 'free hit'}`);
  if (input.extra === 'WIDE' && !def.allowedOnWide) throw new RuleViolation(`A batter cannot be ${def.label} off a wide`);
  if ((input.extra === 'BYE' || input.extra === 'LEG_BYE') && w.kind !== 'RUN_OUT' && w.kind !== 'OBSTRUCTING_FIELD')
    throw new RuleViolation('Only run out or obstruction can happen with byes or leg byes');
  if (w.kind !== 'RUN_OUT' && w.kind !== 'OBSTRUCTING_FIELD' && input.runs > 0 && input.extra === 'NONE')
    throw new RuleViolation('Runs cannot be scored with this dismissal');
  if (inn.batters.get(outId)?.dismissal != null) throw new RuleViolation('That batter is already out');
}

function isHatTrick(inn: InningsState, bowlerId: string): boolean {
  const mine = inn.balls.filter((b) => b.bowlerId === bowlerId && (b.isLegal || b.isWicket));
  if (mine.length < 3) return false;
  return mine.slice(-3).every((b) => b.isWicket && b.input.wicket != null && DISMISSALS[b.input.wicket.kind].bowlerCredited);
}

function swap(inn: InningsState): void {
  const t = inn.strikerId;
  inn.strikerId = inn.nonStrikerId;
  inn.nonStrikerId = t;
}

/* ---------------------------------------------------------------- personnel */

function changeBowler(s: MatchState, e: EventOf<'ChangeBowler'>): void {
  const inn = s.activeInnings;
  if (!inn) throw new RuleViolation('No innings in progress');
  const team = s.config.team(inn.bowlingTeamId);
  if (!teamPlayer(team, e.bowlerId)) throw new RuleViolation(`Bowler must be from ${team.name}`);
  if (e.bowlerId === inn.lastOverBowlerId) throw new RuleViolation('A bowler cannot bowl consecutive overs');
  const maxOvers = s.config.rules.maxOversPerBowler;
  const startOfOver = inn.legalBalls % s.config.rules.ballsPerOver === 0 && inn.currentOver == null;
  if (maxOvers != null && startOfOver) {
    const done = inn.bowlers.get(e.bowlerId)?.legalBalls ?? 0;
    if (done >= maxOvers * s.config.rules.ballsPerOver) throw new RuleViolation(`This bowler has used all ${maxOvers} overs`);
  }
  if (e.bowlerId === inn.bowlerId) throw new RuleViolation('That bowler is already bowling');
  inn.bowlerId = e.bowlerId;
  getOrPut(inn.bowlers, e.bowlerId, () => new BowlerStats(e.bowlerId));
}

function newBatter(s: MatchState, e: EventOf<'NewBatter'>): void {
  const inn = s.activeInnings;
  if (!inn) throw new RuleViolation('No innings in progress');
  const team = s.config.team(inn.battingTeamId);
  if (!teamPlayer(team, e.batterId)) throw new RuleViolation(`Batter must be from ${team.name}`);
  if (e.batterId === inn.strikerId || e.batterId === inn.nonStrikerId) throw new RuleViolation('That batter is already at the crease');
  const existing = inn.batters.get(e.batterId);
  if (existing && !existing.retiredHurt) throw new RuleViolation('That batter has already batted');
  if (inn.strikerId != null && inn.nonStrikerId != null) throw new RuleViolation('Both batters are already at the crease');
  let stats = existing;
  if (!stats) {
    stats = new BatterStats(e.batterId, inn.batters.size + 1);
    inn.batters.set(e.batterId, stats);
  }
  stats.retiredHurt = false;
  stats.dismissal = null;
  if (inn.strikerId == null) inn.strikerId = e.batterId;
  else inn.nonStrikerId = e.batterId;
  const partner = inn.strikerId === e.batterId ? inn.nonStrikerId : inn.strikerId;
  if (partner != null) inn.partnerships.push(new Partnership(inn.wickets + 1, partner, e.batterId));
}

function swapStrike(s: MatchState): void {
  const inn = s.activeInnings;
  if (!inn) throw new RuleViolation('No innings in progress');
  if (inn.strikerId == null || inn.nonStrikerId == null) throw new RuleViolation('Two batters are needed to swap strike');
  swap(inn);
}

function batterLeaves(s: MatchState, e: EventOf<'BatterLeaves'>): void {
  const inn = s.activeInnings;
  if (!inn) throw new RuleViolation('No innings in progress');
  if (e.batterId !== inn.strikerId && e.batterId !== inn.nonStrikerId) throw new RuleViolation('Batter is not at the crease');
  const bs = getValue(inn.batters, e.batterId);
  const def = LEAVE_KINDS[e.kind];
  if (!def) throw new RuleViolation('Unknown retirement kind');
  if (e.kind === 'RETIRED_HURT') {
    bs.retiredHurt = true;
    bs.dismissal = new DismissalInfo(def.label, null, null, false);
  } else {
    bs.dismissal = new DismissalInfo(def.label, null, null, true);
    inn.wickets++;
    inn.fallOfWickets.push(new FallOfWicket(inn.wickets, inn.runs, inn.legalBalls, e.batterId));
  }
  const cp = inn.currentPartnership;
  if (cp) cp.ended = true;
  if (inn.strikerId === e.batterId) inn.strikerId = null;
  else inn.nonStrikerId = null;
  const name = s.config.player(e.batterId)?.name ?? e.batterId;
  s.commentary.push({ eventId: e.id, overText: inn.oversText, text: `${name} ${def.label}`, kind: 'WICKET' });
  if (def.countsAsWicket && inn.wickets >= inn.maxWickets) closeInnings(s, inn, 'All out', e.id);
  normalizeLastMan(s, inn);
}

function penalty(s: MatchState, e: EventOf<'Penalty'>): void {
  if (!Number.isInteger(e.runs) || e.runs < 1 || e.runs > 10) throw new RuleViolation('Penalty must be 1 to 10 runs');
  s.config.team(e.teamId);
  const inn = s.activeInnings;
  if (inn && inn.battingTeamId === e.teamId) {
    inn.runs += e.runs;
    inn.extras.penalties += e.runs;
    const cp = inn.currentPartnership;
    if (cp) cp.runs += e.runs;
    if (inn.target != null && inn.runs >= inn.target) closeInnings(s, inn, 'Target reached', e.id);
  } else {
    // Awarded to the fielding side: added to their next innings, or to their last one if they will
    // not bat again (which changes the current target).
    const regular = s.innings.filter((i) => !i.isSuperOver);
    const battedCount = regular.filter((i) => i.battingTeamId === e.teamId).length;
    if (battedCount >= s.config.rules.inningsPerSide) {
      const last = [...regular].reverse().find((i) => i.battingTeamId === e.teamId)!;
      last.runs += e.runs;
      last.extras.penalties += e.runs;
      const cur = s.activeInnings;
      if (cur && cur.revisedTarget == null && cur.target != null) cur.target = cur.target + e.runs;
    } else {
      s.pendingPenalties.set(e.teamId, (s.pendingPenalties.get(e.teamId) ?? 0) + e.runs);
    }
  }
  s.commentary.push({ eventId: e.id, overText: s.current?.oversText ?? '', text: `${e.runs} penalty runs to ${s.config.team(e.teamId).name}`, kind: 'NOTE' });
}

function reviseTarget(s: MatchState, e: EventOf<'ReviseTarget'>): void {
  if (!Number.isInteger(e.overs) || e.overs < 1) throw new RuleViolation('Overs must be at least 1');
  if (e.target != null && e.target < 1) throw new RuleViolation('Target must be positive');
  const inn = s.activeInnings;
  if (inn) {
    if (e.overs * inn.ballsPerOver < inn.legalBalls) throw new RuleViolation('More overs have already been bowled');
    inn.maxOvers = e.overs;
    if (e.target != null) {
      inn.revisedTarget = e.target;
      inn.target = e.target;
    }
    if (inn.target != null && inn.runs >= inn.target) closeInnings(s, inn, 'Target reached', e.id);
    else if (inn.legalBalls >= inn.maxBalls) closeInnings(s, inn, 'Overs completed', e.id);
  } else {
    s.pendingOversOverride = e.overs;
    s.pendingTargetOverride = e.target;
  }
  s.commentary.push({ eventId: e.id, overText: inn?.oversText ?? '', text: `Revised: ${e.overs} overs${e.target != null ? `, target ${e.target}` : ''}`, kind: 'NOTE' });
}

/* ---------------------------------------------------------------- pending action */

function updatePending(s: MatchState): void {
  const inn = s.activeInnings;
  if (s.status === 'ABANDONED') s.pending = 'MATCH_COMPLETE';
  else if (s.status === 'COMPLETED' && s.result?.type !== 'TIE') s.pending = 'MATCH_COMPLETE';
  else if (s.status === 'COMPLETED') s.pending = 'START_INNINGS'; // super over possible
  else if (inn == null) s.pending = 'START_INNINGS';
  else if (inn.strikerId == null || (inn.nonStrikerId == null && !(s.config.rules.lastManStands && inn.wickets === inn.maxWickets - 1))) s.pending = 'SELECT_BATTER';
  else if (inn.bowlerId == null) s.pending = 'SELECT_BOWLER';
  else s.pending = 'NONE';
}
