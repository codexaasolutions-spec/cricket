/*
 * Flat, display-ready scorecard rows built from a MatchState (port of Scorecard.kt). Used by the
 * UI, PDF/image export and CSV/JSON — output is byte-identical to the Android app.
 */
import type { MatchState } from './state';
import { formatFixed } from '../util';

export interface BattingRow {
  playerId: string;
  name: string;
  dismissal: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  notOut: boolean;
  atCrease: boolean;
}

export interface BowlingRow {
  playerId: string;
  name: string;
  overs: string;
  maidens: number;
  runs: number;
  wickets: number;
  economy: number;
  wides: number;
  noBalls: number;
  dots: number;
}

export interface InningsCard {
  title: string;
  teamName: string;
  total: string;
  batting: BattingRow[];
  didNotBat: string[];
  extras: string;
  bowling: BowlingRow[];
  fallOfWickets: string[];
  partnerships: string[];
  /** Cumulative runs at the end of each over (worm chart): [over, runs]. */
  overByOver: [number, number][];
  runRate: number;
  target: number | null;
}

const round2 = (d: number) => Math.round(d * 100) / 100;
const fmt = (d: number) => formatFixed(d, 2);
const csvCell = (s: string) => (/[,"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

export function ordinal(n: number): string {
  const m100 = n % 100;
  if (m100 >= 11 && m100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export class Scorecard {
  constructor(
    readonly title: string,
    readonly subtitle: string,
    readonly result: string | null,
    readonly playerOfMatch: string | null,
    readonly innings: InningsCard[],
  ) {}

  toJsonObject(): unknown {
    return {
      title: this.title,
      subtitle: this.subtitle,
      result: this.result,
      playerOfMatch: this.playerOfMatch,
      innings: this.innings.map((c) => ({
        title: c.title,
        team: c.teamName,
        total: c.total,
        extras: c.extras,
        runRate: round2(c.runRate),
        target: c.target,
        batting: c.batting.map((b) => ({
          player: b.name,
          dismissal: b.dismissal,
          runs: b.runs,
          balls: b.balls,
          fours: b.fours,
          sixes: b.sixes,
          strikeRate: round2(b.strikeRate),
          notOut: b.notOut,
        })),
        didNotBat: c.didNotBat,
        bowling: c.bowling.map((b) => ({
          player: b.name,
          overs: b.overs,
          maidens: b.maidens,
          runs: b.runs,
          wickets: b.wickets,
          economy: round2(b.economy),
          wides: b.wides,
          noBalls: b.noBalls,
          dots: b.dots,
        })),
        fallOfWickets: c.fallOfWickets,
        partnerships: c.partnerships,
        overByOver: c.overByOver.map(([o, r]) => ({ over: o, runs: r })),
      })),
    };
  }

  toJson(): string {
    return JSON.stringify(this.toJsonObject());
  }

  toCsv(): string {
    const lines: string[] = [];
    const row = (...cells: unknown[]) => lines.push(cells.map((c) => csvCell(c == null ? '' : String(c))).join(','));
    row('Match', this.title);
    row('Details', this.subtitle);
    row('Result', this.result ?? 'In progress');
    row('Player of the Match', this.playerOfMatch ?? '');
    for (const c of this.innings) {
      lines.push('');
      row(c.title, c.teamName, c.total);
      row('Batter', 'Dismissal', 'R', 'B', '4s', '6s', 'SR');
      c.batting.forEach((b) => row(b.name, b.dismissal, b.runs, b.balls, b.fours, b.sixes, fmt(b.strikeRate)));
      row('Extras', c.extras);
      if (c.didNotBat.length > 0) row('Did not bat', c.didNotBat.join('; '));
      row('Bowler', 'O', 'M', 'R', 'W', 'Econ', 'Wd', 'Nb', 'Dots');
      c.bowling.forEach((b) => row(b.name, b.overs, b.maidens, b.runs, b.wickets, fmt(b.economy), b.wides, b.noBalls, b.dots));
      row('Fall of wickets', c.fallOfWickets.join('; '));
      row('Partnerships', c.partnerships.join('; '));
      row('Over', 'Cumulative runs');
      c.overByOver.forEach(([o, r]) => row(o, r));
    }
    return lines.map((l) => l + '\n').join('');
  }

  toText(): string {
    const out: string[] = [this.title, this.subtitle];
    if (this.result) out.push(this.result);
    for (const c of this.innings) {
      out.push('', `${c.title}: ${c.teamName} ${c.total}`);
      c.batting.forEach((b) => out.push(`  ${b.name.padEnd(22)} ${b.dismissal.padEnd(26)} ${String(b.runs).padStart(4)} ${String(b.balls).padStart(4)}`));
      out.push(`  Extras ${c.extras}`);
      c.bowling.forEach((b) => out.push(`  ${b.name.padEnd(22)} ${b.overs.padStart(5)} ${String(b.maidens).padStart(2)} ${String(b.runs).padStart(4)} ${String(b.wickets).padStart(2)}`));
    }
    return out.map((l) => l + '\n').join('');
  }

  static from(state: MatchState): Scorecard {
    const cfg = state.config;
    const bpo = cfg.rules.ballsPerOver;
    let regularNo = 0;
    let soNo = 0;
    const cards: InningsCard[] = state.innings.map((inn) => {
      const team = cfg.team(inn.battingTeamId);
      const title = inn.isSuperOver ? `Super Over ${++soNo}` : `Innings ${++regularNo}`;
      const batting: BattingRow[] = [...inn.batters.values()]
        .sort((a, b) => a.position - b.position)
        .map((b) => ({
          playerId: b.playerId,
          name: (cfg.player(b.playerId)?.name ?? b.playerId) + (b.playerId === inn.strikerId && !inn.completed ? '*' : ''),
          dismissal: b.dismissal?.describe(cfg) ?? 'not out',
          runs: b.runs,
          balls: b.balls,
          fours: b.fours,
          sixes: b.sixes,
          strikeRate: b.strikeRate,
          notOut: !b.isOut,
          atCrease: b.playerId === inn.strikerId || b.playerId === inn.nonStrikerId,
        }));
      const dnb = team.players.filter((p) => !inn.batters.has(p.id)).map((p) => p.name);
      const bowling: BowlingRow[] = [...inn.bowlers.values()]
        .filter((b) => b.legalBalls > 0 || b.wides + b.noBalls > 0)
        .map((b) => ({
          playerId: b.playerId,
          name: cfg.player(b.playerId)?.name ?? b.playerId,
          overs: b.oversText(bpo),
          maidens: b.maidens,
          runs: b.runsConceded,
          wickets: b.wickets,
          economy: b.economy(bpo),
          wides: b.wides,
          noBalls: b.noBalls,
          dots: b.dots,
        }));
      const fow = inn.fallOfWickets.map((f) => `${f.wicketNumber}-${f.score} (${cfg.player(f.playerId)?.name ?? f.playerId}, ${f.oversText(bpo)} ov)`);
      const parts = inn.partnerships
        .filter((p) => p.runs > 0 || p.balls > 0 || !p.ended)
        .map((p) => {
          const a = cfg.player(p.batter1Id)?.shortName ?? p.batter1Id;
          const b = cfg.player(p.batter2Id)?.shortName ?? p.batter2Id;
          return `${ordinal(p.wicketNumber)} wkt: ${p.runs} (${p.balls}b) ${a} ${p.batter1Runs}, ${b} ${p.batter2Runs}`;
        });
      let cum = 0;
      const worm: [number, number][] = inn.overs
        .filter((o) => o.completed && o.legalBalls === bpo)
        .map((o) => {
          cum += o.runs;
          return [o.index + 1, cum];
        });
      return {
        title,
        teamName: team.name,
        total: (inn.wickets >= inn.maxWickets ? `${inn.runs} all out` : `${inn.runs}/${inn.wickets}`) + ` (${inn.oversText} ov)`,
        batting,
        didNotBat: dnb,
        extras: inn.extras.describe(),
        bowling,
        fallOfWickets: fow,
        partnerships: parts,
        overByOver: worm,
        runRate: inn.currentRunRate,
        target: inn.target,
      };
    });
    const subtitle = [cfg.tournament, cfg.venue, `${cfg.rules.oversPerInnings} overs`].filter((s) => s.trim() !== '').join(' • ');
    return new Scorecard(
      cfg.title.trim() === '' ? `${cfg.teamA.name} vs ${cfg.teamB.name}` : cfg.title,
      subtitle,
      state.result?.text ?? null,
      state.playerOfMatchId != null ? cfg.player(state.playerOfMatchId)?.name ?? null : null,
      cards,
    );
  }
}
