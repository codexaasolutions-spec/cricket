/*
 * Automatic text commentary built only from confirmed scoring events (port of Commentary.kt).
 * Phrasing is picked deterministically from the event id (Java String.hashCode), so the same
 * match yields the same text on Android and on the web. Labelled "auto commentary" in the UI.
 */
import type { MatchConfig } from './model';
import type { BallRecord, CommentaryEntry, Highlight, InningsState, OverSummary } from './state';
import { javaHashCode } from '../util';

const fourLines = [
  'FOUR! %s finds the gap and it races away to the rope.',
  'FOUR! Beautifully timed by %s.',
  'FOUR! %s pierces the field — no stopping that.',
  'FOUR! Crisp shot from %s, all along the ground.',
];
const sixLines = [
  'SIX! %s sends it high over the boundary!',
  "SIX! Huge hit from %s — that's gone all the way.",
  'SIX! %s clears the rope with ease.',
  'SIX! Massive! %s launches it into the crowd.',
];
const dotLines = ['Dot ball. %s defends.', 'No run. Good delivery from %s.', "%s can't get that away."];
const wicketLines = ['WICKET! %s has to go.', 'OUT! %s is dismissed.', 'WICKET! Big breakthrough — %s departs.'];

function pick(list: string[], id: string): string {
  return list[(javaHashCode(id) & 0x7fffffff) % list.length];
}

function fmt(template: string, arg: string): string {
  return template.replace('%s', arg);
}

function name(cfg: MatchConfig, id: string | null): string {
  return (id != null ? cfg.player(id)?.name : undefined) ?? 'the batter';
}

export const Commentary = {
  forBall(cfg: MatchConfig, b: BallRecord, inn: InningsState, bpo: number): CommentaryEntry {
    const bowler = name(cfg, b.bowlerId);
    const striker = name(cfg, b.strikerId);
    const prefix = `${bowler} to ${striker}: `;
    const fh = b.wasFreeHit ? 'Free hit. ' : '';
    const over = b.overBallText(bpo);
    if (b.isWicket) {
      const out = name(cfg, b.wicketPlayerId);
      const bs = b.wicketPlayerId != null ? inn.batters.get(b.wicketPlayerId) : undefined;
      const how = bs?.dismissal?.describe(cfg) ?? '';
      const runs = bs ? ` ${bs.runs} (${bs.balls})` : '';
      const text = prefix + fh + fmt(pick(wicketLines, b.eventId), out) + ` ${how}.${runs}`;
      return { eventId: b.eventId, overText: over, text: text.trim(), kind: 'WICKET' };
    }
    let body: string;
    switch (b.input.extra) {
      case 'WIDE':
        body = b.extraRuns > 1 ? `Wide, and they get ${b.extraRuns} in total.` : 'Wide ball.';
        break;
      case 'NO_BALL': {
        body = 'No-ball! ';
        if (b.batterRuns === 6 && b.input.boundary) body += fmt(pick(sixLines, b.eventId), striker);
        else if (b.batterRuns === 4 && b.input.boundary) body += fmt(pick(fourLines, b.eventId), striker);
        else if (b.input.runs > 0) body += `${b.input.runs} run${b.input.runs > 1 ? 's' : ''} as well.`;
        if (cfg.rules.freeHitOnNoBall) body += ' Free hit coming up.';
        break;
      }
      case 'BYE':
        body = `${b.input.runs} bye${b.input.runs > 1 ? 's' : ''}.`;
        break;
      case 'LEG_BYE':
        body = `${b.input.runs} leg bye${b.input.runs > 1 ? 's' : ''}.`;
        break;
      default:
        if (b.input.boundary && b.batterRuns === 6) body = fmt(pick(sixLines, b.eventId), striker);
        else if (b.input.boundary && b.batterRuns === 4) body = fmt(pick(fourLines, b.eventId), striker);
        else if (b.batterRuns === 0) body = fmt(pick(dotLines, b.eventId), javaHashCode(b.eventId) % 2 === 0 ? striker : bowler);
        else if (b.batterRuns === 1) body = 'Single taken.';
        else body = `${b.batterRuns} runs.`;
    }
    return { eventId: b.eventId, overText: over, text: prefix + fh + body, kind: b.input.boundary ? 'BOUNDARY' : 'BALL' };
  },

  endOfOver(cfg: MatchConfig, over: OverSummary, inn: InningsState): CommentaryEntry {
    const bowler = name(cfg, over.lastBowlerId);
    const team = cfg.team(inn.battingTeamId).shortName;
    const maiden = over.maiden ? ` A maiden from ${bowler}!` : '';
    const text =
      `End of over ${over.index + 1}: ${over.runs} run${over.runs === 1 ? '' : 's'}, ` +
      `${over.wickets} wicket${over.wickets === 1 ? '' : 's'}. ${team} ${inn.runs}/${inn.wickets}.${maiden}`;
    return { eventId: over.balls[over.balls.length - 1].eventId, overText: inn.oversText, text, kind: 'OVER' };
  },

  milestone(cfg: MatchConfig, h: Highlight, inn: InningsState): string {
    const n = name(cfg, h.playerId);
    const b = h.playerId != null ? inn.batters.get(h.playerId) : undefined;
    switch (h.type) {
      case 'FIFTY':
        return b ? `FIFTY for ${n}! ${b.runs} off ${b.balls} balls.` : `Fifty for ${n}`;
      case 'HUNDRED':
        return b ? `CENTURY for ${n}! ${b.runs} off ${b.balls} balls.` : `Century for ${n}`;
      case 'HAT_TRICK':
        return `HAT-TRICK for ${n}!`;
      default:
        return h.text;
    }
  },
};
