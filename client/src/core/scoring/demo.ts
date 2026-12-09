/*
 * Plays a deterministic random match through the real rules engine (port of DemoMatch.kt). Used for
 * the Graphics Studio preview (clearly labelled as sample data) and for randomized engine tests.
 * It never feeds a real broadcast.
 */
import { Ball, Ev, MatchConfig, ballInput, playerRef, rulesForOvers, teamSheet } from './model';
import type { BallInput, DismissalKind, PlayerRole } from './model';
import { MatchEngine } from './engine';
import type { InningsState } from './state';
import { JavaRandom } from '../javaRandom';

export const DemoMatch = {
  config(overs = 20): MatchConfig {
    const a = ['Usman Tariq', 'Hamza Iqbal', 'Muhammad Abdullah Shafique', 'Zeeshan Ali (c)', 'Bilal Ahmed', 'Fahad Raza', 'Asad Mehmood', 'Kashif Nawaz', 'Imran Saleem', 'Waqas Anjum', 'Junaid Akhtar'];
    const b = ['Saad Malik', 'Ali Haider', 'Talha Javed', 'Noman Arif (c)', 'Rizwan Qadir', 'Shahzaib Khan', 'Daniyal Aslam', 'Haris Mehdi', 'Umair Farooq', 'Adnan Baig', 'Sohail Riaz'];
    const team = (id: string, name: string, short: string, color: number, names: string[]) =>
      teamSheet({
        id,
        name,
        shortName: short,
        primaryColor: color,
        secondaryColor: 0xffffffff,
        players: names.map((n, i) =>
          playerRef({
            id: `${id}-${i}`,
            name: n.endsWith(' (c)') ? n.slice(0, -4) : n,
            jersey: i + 1,
            isCaptain: n.endsWith('(c)'),
            isWicketKeeper: i === 5,
            role: (i < 5 ? 'BATTER' : i < 7 ? 'ALL_ROUNDER' : 'BOWLER') as PlayerRole,
          }),
        ),
      });
    return new MatchConfig({
      id: 'demo',
      title: 'Chenab Lions vs Margalla Falcons',
      tournament: 'Ramzan Night Cup 2026',
      venue: 'Model Town Ground',
      teamA: team('cl', 'Chenab Lions', 'CHL', 0xff0e7c3a, a),
      teamB: team('mf', 'Margalla Falcons', 'MGF', 0xff7a1fa2, b),
      rules: rulesForOvers(overs),
      tossWinnerId: 'mf',
      tossDecision: 'BOWL',
      umpires: ['Aleem Akhtar', 'Kamran Butt'],
      commentators: ['Tariq Mehmood'],
    });
  },

  /**
   * Plays until [stopAfterSecondInningsBalls] legal balls of the chase (or the end of the match).
   * [wild] adds rare events (penalties, retirements, run outs of the non-striker) for fuzzing.
   */
  play(seed: number, config: MatchConfig = DemoMatch.config(), stopAfterSecondInningsBalls = Number.MAX_SAFE_INTEGER, wild = false): MatchEngine {
    const rnd = new JavaRandom(seed);
    const engine = new MatchEngine(config);
    let n = 0;
    const id = () => `d${seed}-${n++}`;
    let guard = 0;
    while (guard++ < 5000) {
      const s = engine.state;
      const inn = s.current;
      switch (s.pending) {
        case 'MATCH_COMPLETE':
          return engine;
        case 'START_INNINGS': {
          if (s.status === 'COMPLETED') return engine; // tie: leave the super over to the caller
          const bat = s.nextBattingTeamId();
          if (bat == null) return engine;
          const batTeam = config.team(bat);
          const bowlTeam = config.opponentOf(bat);
          engine.apply(Ev.startInnings(id(), 0, bat, batTeam.players[0].id, batTeam.players[1].id, bowlTeam.players[10].id));
          break;
        }
        case 'SELECT_BATTER': {
          const team = config.team(inn!.battingTeamId);
          const next = team.players.find(
            (p) => !inn!.batters.has(p.id) || (inn!.batters.get(p.id)!.retiredHurt && p.id !== inn!.strikerId && p.id !== inn!.nonStrikerId),
          );
          if (!next) return engine;
          engine.apply(Ev.newBatter(id(), 0, next.id));
          break;
        }
        case 'SELECT_BOWLER': {
          const team = config.team(inn!.bowlingTeamId);
          const candidates = rnd.shuffled(team.players.slice(-6));
          const ok =
            candidates.find((p) => engine.wouldAccept(Ev.changeBowler('probe', 0, p.id)) == null) ??
            team.players.find((p) => engine.wouldAccept(Ev.changeBowler('probe', 0, p.id)) == null)!;
          engine.apply(Ev.changeBowler(id(), 0, ok.id));
          break;
        }
        case 'NONE': {
          if (s.innings.length >= 2 && inn!.legalBalls >= stopAfterSecondInningsBalls) return engine;
          if (wild && rnd.nextInt(200) === 0) {
            engine.apply(Ev.penalty(id(), 0, rnd.nextBoolean() ? inn!.battingTeamId : inn!.bowlingTeamId, 5));
            break;
          }
          if (wild && rnd.nextInt(250) === 0) {
            engine.apply(Ev.batterLeaves(id(), 0, inn!.strikerId!, rnd.nextBoolean() ? 'RETIRED_HURT' : 'RETIRED_OUT'));
            break;
          }
          const input = randomBall(rnd, inn!, config, wild);
          const r = engine.apply(Ev.ball(id(), 0, input));
          if (r.kind === 'Rejected') engine.apply(Ev.ball(id(), 0, Ball.dot()));
          break;
        }
      }
    }
    return engine;
  },
};

function randomBall(rnd: JavaRandom, inn: InningsState, cfg: MatchConfig, wild: boolean): BallInput {
  const fielders = cfg.team(inn.bowlingTeamId).players;
  const roll = rnd.nextInt(1000);
  if (roll < 330) return Ball.dot();
  if (roll < 600) return Ball.runs(1);
  if (roll < 690) return Ball.runs(2);
  if (roll < 705) return Ball.runs(3);
  if (roll < 805) return Ball.runs(4);
  if (roll < 855) return Ball.runs(6);
  if (roll < 885) return Ball.wide(rnd.nextInt(8) === 0 ? 1 : 0);
  if (roll < 900) return Ball.noBall([0, 0, 1, 4][rnd.nextInt(4)]);
  if (roll < 915) return Ball.legBye(1 + rnd.nextInt(2));
  if (roll < 922) return Ball.bye(1);
  if (roll < 975) {
    const kinds: DismissalKind[] = ['BOWLED', 'CAUGHT', 'CAUGHT', 'LBW', 'STUMPED'];
    return Ball.wicket(kinds[rnd.nextInt(kinds.length)], fielders[rnd.nextInt(fielders.length)].id);
  }
  if (wild && roll < 990) {
    const runs = rnd.nextInt(3);
    const out = rnd.nextBoolean() ? inn.strikerId : inn.nonStrikerId;
    return ballInput({ runs, wicket: { kind: 'RUN_OUT', playerOutId: out, fielderId: fielders[rnd.nextInt(fielders.length)].id } });
  }
  return Ball.runs(1);
}
