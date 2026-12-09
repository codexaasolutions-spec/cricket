/*
 * Player statistics aggregated across recorded matches (port of CareerStats.kt). Every number is
 * computed from real match states; super-over performances are excluded, as is standard.
 */
import type { MatchState } from './state';

export class CareerStats {
  matches = 0;
  innings = 0;
  notOuts = 0;
  runs = 0;
  ballsFaced = 0;
  fours = 0;
  sixes = 0;
  highest = 0;
  highestNotOut = false;
  fifties = 0;
  hundreds = 0;
  ballsBowled = 0;
  runsConceded = 0;
  wickets = 0;
  bestWickets = 0;
  bestRuns = 0;
  bowlingInnings = 0;
  ballsPerOver = 6;

  constructor(readonly playerId: string) {}

  get dismissals(): number {
    return this.innings - this.notOuts;
  }
  get battingAverage(): number | null {
    return this.dismissals === 0 ? null : this.runs / this.dismissals;
  }
  get strikeRate(): number {
    return this.ballsFaced === 0 ? 0 : (this.runs * 100) / this.ballsFaced;
  }
  get bowlingAverage(): number | null {
    return this.wickets === 0 ? null : this.runsConceded / this.wickets;
  }
  get economy(): number {
    return this.ballsBowled === 0 ? 0 : (this.runsConceded * this.ballsPerOver) / this.ballsBowled;
  }
  get highestText(): string {
    return this.innings === 0 ? '-' : `${this.highest}${this.highestNotOut ? '*' : ''}`;
  }
  get bestBowlingText(): string {
    return this.bowlingInnings === 0 ? '-' : `${this.bestWickets}/${this.bestRuns}`;
  }

  static compute(matches: MatchState[]): Map<string, CareerStats> {
    const out = new Map<string, CareerStats>();
    const get = (id: string) => {
      let c = out.get(id);
      if (!c) {
        c = new CareerStats(id);
        out.set(id, c);
      }
      return c;
    };
    for (const m of matches) {
      if (m.innings.length === 0) continue;
      [...m.config.teamA.players, ...m.config.teamB.players].forEach((p) => get(p.id).matches++);
      for (const inn of m.innings.filter((i) => !i.isSuperOver)) {
        for (const b of inn.batters.values()) {
          const c = get(b.playerId);
          c.innings++;
          if (!b.isOut) c.notOuts++;
          c.runs += b.runs;
          c.ballsFaced += b.balls;
          c.fours += b.fours;
          c.sixes += b.sixes;
          if (b.runs > c.highest || (b.runs === c.highest && !b.isOut)) {
            c.highest = b.runs;
            c.highestNotOut = !b.isOut;
          }
          if (b.runs >= 100) c.hundreds++;
          else if (b.runs >= 50) c.fifties++;
        }
        for (const bw of inn.bowlers.values()) {
          if (bw.legalBalls === 0 && bw.runsConceded === 0) continue;
          const c = get(bw.playerId);
          c.ballsPerOver = inn.ballsPerOver;
          c.bowlingInnings++;
          c.ballsBowled += bw.legalBalls;
          c.runsConceded += bw.runsConceded;
          c.wickets += bw.wickets;
          if (bw.wickets > c.bestWickets || (bw.wickets === c.bestWickets && (c.bowlingInnings === 1 || bw.runsConceded < c.bestRuns))) {
            c.bestWickets = bw.wickets;
            c.bestRuns = bw.runsConceded;
          }
        }
      }
    }
    return out;
  }
}
