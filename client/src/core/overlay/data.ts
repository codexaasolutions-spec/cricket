// Port of overlay/BroadcastData.kt — everything the graphics show, extracted from a MatchState snapshot.
import type { MatchState } from '../scoring/state';
import type { TeamSheet, PlayerRef } from '../scoring/model';
import { formatFixed } from '../util';
import { Scorecard, type InningsCard } from '../scoring/scorecard';

export interface AirInnings { card: InningsCard; batting: TeamInfo; bowling: TeamInfo; battersHidden: boolean; bowlersHidden: boolean }

export interface TeamInfo { id: string; name: string; short: string; primary: number; secondary: number; logoKey: string | null }

export class BatterLine {
  constructor(readonly playerId: string, readonly name: string, readonly runs: number, readonly balls: number,
    readonly fours: number, readonly sixes: number, readonly onStrike: boolean) {}
  get strikeRate(): string { return this.balls === 0 ? '0.0' : formatFixed((this.runs * 100) / this.balls, 1); }
}

export class BowlerLine {
  constructor(readonly playerId: string, readonly name: string, readonly overs: string, readonly maidens: number,
    readonly runs: number, readonly wickets: number, readonly economy: string) {}
  get figures(): string { return `${this.wickets}-${this.runs}`; }
}

export interface PlayerStatLine { label: string; value: string }

export interface BroadcastDataInit {
  title: string; tournament: string; venue: string;
  teamA: TeamInfo; teamB: TeamInfo; batting: TeamInfo; bowling: TeamInfo;
  runs: number; wickets: number; overs: string; maxOvers: number; inningsLabel: string;
  crr: string; rrr: string | null; target: number | null; equation: string | null;
  striker: BatterLine | null; nonStriker: BatterLine | null; bowler: BowlerLine | null;
  thisOver: string[]; lastSix: string[]; partnershipRuns: number; partnershipBalls: number;
  freeHit: boolean; tossText: string | null; resultText: string | null; playerOfMatch: string | null;
  lastWicket: string | null; fallOfWickets: string[]; playingXiA: string[]; playingXiB: string[];
  firstInningsSummary: string | null; umpires: string[]; commentators: string[]; started: boolean;
  /** Score-only teams (no real players): their player lines are hidden on air. */
  battersHidden?: boolean; bowlerHidden?: boolean;
}

const roleText = (p: PlayerRef) => {
  const s = p.role.toLowerCase().replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const xiName = (p: PlayerRef) => {
  const tags = [p.isCaptain ? '(c)' : null, p.isWicketKeeper ? '(wk)' : null].filter((x): x is string => x != null);
  return p.name + (tags.length ? ' ' + tags.join(' ') : '');
};

export class BroadcastData implements BroadcastDataInit {
  inningsAnalysis() {
    const inn = this.state?.current;
    if (!inn) return null;
    return {
      extras: inn.extras.total,
      batters: this.battersHidden ? [] : [...inn.batters.values()].sort((a, b) => a.position - b.position).map((b) => ({
        name: this.state!.config.player(b.playerId)?.name ?? '', runs: b.runs, balls: b.balls,
        active: !b.isOut && (b.playerId === inn.strikerId || b.playerId === inn.nonStrikerId),
      })),
      overs: inn.overs.map((o) => ({ number: o.index + 1, runs: o.runs, wickets: o.wickets })),
    };
  }
  /** Full scorecards of every innings played so far, as shown on air. */
  scorecards(): AirInnings[] {
    const s = this.state;
    if (!s) return [];
    if (!this.airInnings) {
      this.airInnings = Scorecard.from(s).innings.map((card, i) => {
        const batA = s.innings[i].battingTeamId === this.teamA.id;
        const [bat, bowl] = batA ? [s.config.teamA, s.config.teamB] : [s.config.teamB, s.config.teamA];
        return { card, batting: batA ? this.teamA : this.teamB, bowling: batA ? this.teamB : this.teamA, battersHidden: bat.scoreOnly, bowlersHidden: bowl.scoreOnly };
      });
    }
    return this.airInnings;
  }
  private airInnings: AirInnings[] | null = null;
  standings: PlayerStatLine[] = [];
  headToHead: PlayerStatLine[] = [];
  bowlingComparison(): PlayerStatLine[] {
    const inn = this.state?.current;
    if (!inn || this.bowlerHidden) return [];
    return [...inn.bowlers.values()].filter((b) => b.legalBalls > 0 || b.runsConceded > 0)
      .sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded).slice(0, 5)
      .map((b) => ({ label: this.state!.config.player(b.playerId)?.name ?? '', value: `${b.figures()} (${b.oversText(inn.ballsPerOver)})` }));
  }
  title!: string; tournament!: string; venue!: string;
  teamA!: TeamInfo; teamB!: TeamInfo; batting!: TeamInfo; bowling!: TeamInfo;
  runs!: number; wickets!: number; overs!: string; maxOvers!: number; inningsLabel!: string;
  crr!: string; rrr!: string | null; target!: number | null; equation!: string | null;
  striker!: BatterLine | null; nonStriker!: BatterLine | null; bowler!: BowlerLine | null;
  thisOver!: string[]; lastSix!: string[]; partnershipRuns!: number; partnershipBalls!: number;
  freeHit!: boolean; tossText!: string | null; resultText!: string | null; playerOfMatch!: string | null;
  lastWicket!: string | null; fallOfWickets!: string[]; playingXiA!: string[]; playingXiB!: string[];
  firstInningsSummary!: string | null; umpires!: string[]; commentators!: string[]; started!: boolean;
  battersHidden = false; bowlerHidden = false;

  constructor(init: BroadcastDataInit, private readonly state: MatchState | null) {
    Object.assign(this, init);
  }

  get scoreText(): string { return `${this.runs}-${this.wickets}`; }

  /** Card for one player in this match (batting or bowling figures). */
  playerCard(playerId: string): { name: string; lines: PlayerStatLine[] } | null {
    const s = this.state;
    if (!s) return null;
    const p = s.config.player(playerId);
    if (!p) return null;
    const lines: PlayerStatLine[] = [];
    for (const inn of s.innings.filter((i) => !i.isSuperOver)) {
      const b = inn.batters.get(playerId);
      if (b) {
        lines.push({ label: 'Batting', value: `${b.runs}${b.isOut ? '' : '*'} (${b.balls})` });
        lines.push({ label: '4s / 6s', value: `${b.fours} / ${b.sixes}` });
        lines.push({ label: 'Strike rate', value: formatFixed(b.strikeRate, 1) });
        if (b.dismissal?.countsAsWicket) lines.push({ label: 'Out', value: b.dismissal.describe(s.config) });
      }
      const w = inn.bowlers.get(playerId);
      if (w && (w.legalBalls > 0 || w.runsConceded > 0)) {
        lines.push({ label: 'Bowling', value: `${w.figures()} (${w.oversText(inn.ballsPerOver)})` });
        lines.push({ label: 'Economy', value: formatFixed(w.economy(inn.ballsPerOver), 2) });
        lines.push({ label: 'Dot balls', value: `${w.dots}` });
      }
    }
    if (lines.length === 0) lines.push({ label: 'Role', value: roleText(p) });
    return { name: p.name, lines };
  }

  static teamInfo(t: TeamSheet): TeamInfo {
    return { id: t.id, name: t.name, short: t.shortName.slice(0, 4).toUpperCase(), primary: t.primaryColor >>> 0, secondary: t.secondaryColor >>> 0, logoKey: t.logoPath ? `team:${t.id}` : null };
  }

  static from(s: MatchState): BroadcastData {
    const cfg = s.config;
    const a = BroadcastData.teamInfo(cfg.teamA);
    const b = BroadcastData.teamInfo(cfg.teamB);
    const inn = s.current;
    const batId = inn?.battingTeamId ?? cfg.battingFirstTeamId() ?? cfg.teamA.id;
    const batting = batId === a.id ? a : b;
    const bowling = batId === a.id ? b : a;
    const name = (id: string | null | undefined) => (id != null ? cfg.player(id)?.name ?? '' : '');
    const battersHidden = cfg.team(batId).scoreOnly;
    const bowlerHidden = cfg.team(batId === a.id ? b.id : a.id).scoreOnly;

    const batterLine = (id: string | null, onStrike: boolean) => {
      if (!inn || id == null || battersHidden) return null;
      const x = inn.batters.get(id);
      return x ? new BatterLine(id, name(id), x.runs, x.balls, x.fours, x.sixes, onStrike) : null;
    };
    const bowlerId = inn?.bowlerId ?? inn?.lastOverBowlerId ?? null;
    let bowler: BowlerLine | null = null;
    if (inn && bowlerId != null && !bowlerHidden) {
      const w = inn.bowlers.get(bowlerId);
      if (w) bowler = new BowlerLine(bowlerId, name(bowlerId), w.oversText(inn.ballsPerOver), w.maidens, w.runsConceded, w.wickets, formatFixed(w.economy(inn.ballsPerOver), 2));
    }
    let equation: string | null = null;
    if (inn) {
      const need = inn.runsNeeded;
      if (need != null && !inn.completed && need > 0) {
        equation = `${batting.short} need ${need} run${need === 1 ? '' : 's'} from ${inn.ballsRemaining} ball${inn.ballsRemaining === 1 ? '' : 's'}`;
      }
    }
    const regularCount = s.innings.filter((i) => !i.isSuperOver).length;
    const label = inn == null ? 'Pre-match' : inn.isSuperOver ? 'Super Over' : cfg.rules.inningsPerSide === 1 ? (regularCount === 1 ? '1st Innings' : '2nd Innings') : `Innings ${regularCount}`;
    let lastW: string | null = null;
    const f = inn?.fallOfWickets[inn.fallOfWickets.length - 1];
    if (inn && f) {
      const bs = inn.batters.get(f.playerId);
      lastW = battersHidden ? `Wicket ${f.wicketNumber} at ${f.score}` : `${name(f.playerId)} ${bs?.runs ?? 0} (${bs?.balls ?? 0}) — ${bs?.dismissal?.describe(cfg) ?? ''}`;
    }
    const i0 = s.innings[0];
    const first = i0 ? `${cfg.team(i0.battingTeamId).shortName.toUpperCase()} ${i0.runs}/${i0.wickets} (${i0.oversText})` : null;
    const rrr = inn?.requiredRunRate;
    return new BroadcastData({
      title: cfg.title.trim() ? cfg.title : `${cfg.teamA.name} vs ${cfg.teamB.name}`,
      tournament: cfg.tournament, venue: cfg.venue,
      teamA: a, teamB: b, batting, bowling,
      runs: inn?.runs ?? 0, wickets: inn?.wickets ?? 0, overs: inn?.oversText ?? '0.0',
      maxOvers: inn?.maxOvers ?? cfg.rules.oversPerInnings,
      inningsLabel: label,
      crr: formatFixed(inn?.currentRunRate ?? 0, 2),
      rrr: rrr != null ? formatFixed(rrr, 2) : null,
      target: inn?.target ?? null,
      equation,
      striker: batterLine(inn?.strikerId ?? null, true),
      nonStriker: batterLine(inn?.nonStrikerId ?? null, false),
      bowler,
      thisOver: inn?.thisOverBalls.map((x) => x.label) ?? [],
      lastSix: inn?.recentBalls(6).map((x) => x.label) ?? [],
      partnershipRuns: inn?.currentPartnership?.runs ?? 0,
      partnershipBalls: inn?.currentPartnership?.balls ?? 0,
      freeHit: inn?.freeHitNext === true && !inn.completed,
      tossText: cfg.tossText(),
      resultText: s.result?.text ?? null,
      playerOfMatch: s.playerOfMatchId != null && cfg.teamOfPlayer(s.playerOfMatchId)?.scoreOnly !== true ? name(s.playerOfMatchId) : null,
      lastWicket: lastW,
      fallOfWickets: inn?.fallOfWickets.map((x) => `${x.wicketNumber}-${x.score}`) ?? [],
      playingXiA: cfg.teamA.scoreOnly ? [] : cfg.teamA.players.map(xiName),
      playingXiB: cfg.teamB.scoreOnly ? [] : cfg.teamB.players.map(xiName),
      firstInningsSummary: first,
      umpires: cfg.umpires, commentators: cfg.commentators,
      started: inn != null,
      battersHidden, bowlerHidden,
    }, s);
  }
}
