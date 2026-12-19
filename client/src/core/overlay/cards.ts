// Port of overlay/Cards.kt — full-screen panels and lower-third cards. progress 0..1 drives the entrance.
import { Colors, Ease, Text } from './canvas';
import type { PlayerStatLine, TeamInfo } from './data';
import type { Ctx } from './scorebars';
import { inningsAnalysis } from './league';
import { battingScorecard, bowlingScorecard, matchSummary } from './scorecards';

export type CardType =
  | 'MATCH_INTRO' | 'TOURNAMENT_TITLE' | 'TOSS' | 'PLAYING_XI_A' | 'PLAYING_XI_B' | 'BATTER_CARD' | 'BOWLER_CARD'
  | 'PARTNERSHIP' | 'FALL_OF_WICKETS' | 'LAST_WICKET' | 'INNINGS_BREAK' | 'MATCH_RESULT' | 'PLAYER_OF_MATCH'
  | 'PLAYER_STATS' | 'OFFICIALS' | 'TARGET' | 'TIMEOUT' | 'INNINGS_START' | 'BATTING_COMPARISON' | 'BOWLING_COMPARISON' | 'STANDINGS' | 'HEAD_TO_HEAD' | 'INFORMATION' | 'INNINGS_ANALYSIS'
  | 'BATTING_SCORECARD' | 'BOWLING_SCORECARD' | 'MATCH_SUMMARY';

export const CARD_TYPES: Record<CardType, { label: string; fullScreen: boolean }> = {
  MATCH_SUMMARY: { label: 'Match summary', fullScreen: true },
  BATTING_SCORECARD: { label: 'Batting scorecard', fullScreen: true },
  BOWLING_SCORECARD: { label: 'Bowling scorecard', fullScreen: true },
  INNINGS_ANALYSIS: { label: 'Innings analysis', fullScreen: true },
  INFORMATION: { label: 'Information / sponsor', fullScreen: false },
  STANDINGS: { label: 'Local tournament standings', fullScreen: true },
  HEAD_TO_HEAD: { label: 'Local head-to-head', fullScreen: false },
  TARGET: { label: 'Target & chase', fullScreen: false },
  TIMEOUT: { label: 'Timeout', fullScreen: false },
  INNINGS_START: { label: 'Innings start', fullScreen: true },
  BATTING_COMPARISON: { label: 'Batting comparison', fullScreen: false },
  BOWLING_COMPARISON: { label: 'Bowling analysis', fullScreen: false },
  MATCH_INTRO: { label: 'Match title', fullScreen: true },
  TOURNAMENT_TITLE: { label: 'Tournament title', fullScreen: true },
  TOSS: { label: 'Toss', fullScreen: false },
  PLAYING_XI_A: { label: 'Playing XI — team A', fullScreen: true },
  PLAYING_XI_B: { label: 'Playing XI — team B', fullScreen: true },
  BATTER_CARD: { label: 'Striker card', fullScreen: false },
  BOWLER_CARD: { label: 'Bowler card', fullScreen: false },
  PARTNERSHIP: { label: 'Partnership', fullScreen: false },
  FALL_OF_WICKETS: { label: 'Fall of wickets', fullScreen: false },
  LAST_WICKET: { label: 'Last wicket', fullScreen: false },
  INNINGS_BREAK: { label: 'Innings break', fullScreen: true },
  MATCH_RESULT: { label: 'Match result', fullScreen: true },
  PLAYER_OF_MATCH: { label: 'Player of the Match', fullScreen: true },
  PLAYER_STATS: { label: 'Player statistics', fullScreen: false },
  OFFICIALS: { label: 'Umpires & commentators', fullScreen: false },
};
export const CARD_TYPE_LIST = Object.keys(CARD_TYPES) as CardType[];

/** Cards worth offering for a match: player cards are dropped for score-only teams (no real players). */
export function cardsFor(cfg: { teamA: { scoreOnly: boolean }; teamB: { scoreOnly: boolean } } | null | undefined): CardType[] {
  if (!cfg) return CARD_TYPE_LIST;
  const a = cfg.teamA.scoreOnly, b = cfg.teamB.scoreOnly;
  return CARD_TYPE_LIST.filter((c) => {
    if (c === 'PLAYING_XI_A') return !a;
    if (c === 'PLAYING_XI_B') return !b;
    if (c === 'PLAYER_STATS' || c === 'PLAYER_OF_MATCH') return !(a && b);
    if (c === 'BATTING_SCORECARD' || c === 'BOWLING_SCORECARD') return !(a && b);
    if (c === 'BATTING_COMPARISON' || c === 'BOWLING_COMPARISON') return !(a && b);
    if (c === 'BATTER_CARD' || c === 'BOWLER_CARD' || c === 'PARTNERSHIP' || c === 'LAST_WICKET') return !(a && b);
    return true;
  });
}

type Row = [string, string];

export const Cards = {
  draw(x: Ctx, type: CardType, progress: number, arg: string | null) {
    const p = Ease.outCubic(Ease.clamp01(progress));
    const { c, d } = x;
    c.save();
    c.multiplyAlpha(p);
    if (CARD_TYPES[type].fullScreen) c.translate(0, (1 - p) * 40); else c.translate((1 - p) * -60, 0);
    switch (type) {
      case 'MATCH_SUMMARY':
        matchSummary(x);
        break;
      case 'BATTING_SCORECARD':
        battingScorecard(x, arg);
        break;
      case 'BOWLING_SCORECARD':
        bowlingScorecard(x, arg);
        break;
      case 'INNINGS_ANALYSIS':
        inningsAnalysis(x);
        break;
      case 'INFORMATION': {
        let title = 'INFORMATION', body = '';
        try {
          const text = JSON.parse(arg ?? '{}');
          if (typeof text.title === 'string') title = text.title.slice(0, 60);
          if (typeof text.body === 'string') body = text.body.slice(0, 160);
        } catch { /* no operator text supplied */ }
        lowerThird(x, title, body, null);
        break;
      }
      case 'STANDINGS':
        panel(x, 'LOCAL TOURNAMENT · WINS', d.tournament || 'No tournament recorded', d.standings.slice(0, 8).map((r) => [r.label, r.value]), false, 'Saved completed matches only · Ranked by wins; tied teams alphabetical');
        break;
      case 'HEAD_TO_HEAD':
        statsCard(x, 'LOCAL HEAD-TO-HEAD', d.headToHead);
        break;
      case 'TARGET':
        lowerThird(x, d.target != null ? `TARGET ${d.target}` : 'FIRST INNINGS', d.equation ?? `CRR ${d.crr} · ${d.inningsLabel}`, d.batting);
        break;
      case 'TIMEOUT':
        lowerThird(x, 'TIMEOUT', `${d.batting.short} ${d.scoreText} (${d.overs}) · ${d.venue}`, d.batting);
        break;
      case 'INNINGS_START':
        panel(x, d.inningsLabel.toUpperCase(), `${d.batting.name} batting`, d.target != null ? [['Target', `${d.target}`]] : [], true);
        break;
      case 'BATTING_COMPARISON':
        lowerThird(x, 'AT THE CREASE', [d.striker, d.nonStriker].filter((b) => b != null).map((b) => `${b!.name}  ${b!.runs} (${b!.balls})  SR ${b!.strikeRate}`).join('   |   ') || 'No batters selected', d.batting);
        break;
      case 'BOWLING_COMPARISON':
        statsCard(x, 'BOWLING COMPARISON', d.bowlingComparison());
        break;
      case 'MATCH_INTRO':
        panel(x, d.title, [d.tournament, d.venue].filter((v) => v.trim()).join('  •  '), [], true, d.tossText);
        break;
      case 'TOURNAMENT_TITLE':
        panel(x, d.tournament.trim() ? d.tournament : d.title, d.venue, [], false, null, true);
        break;
      case 'TOSS':
        lowerThird(x, 'TOSS', d.tossText ?? 'Toss not recorded', null);
        break;
      case 'PLAYING_XI_A':
        if (d.playingXiA.length) xi(x, d.teamA, d.playingXiA); else lowerThird(x, d.teamA.name.toUpperCase(), 'Players not added', d.teamA);
        break;
      case 'PLAYING_XI_B':
        if (d.playingXiB.length) xi(x, d.teamB, d.playingXiB); else lowerThird(x, d.teamB.name.toUpperCase(), 'Players not added', d.teamB);
        break;
      case 'BATTER_CARD': {
        const b = d.striker;
        if (d.battersHidden) lowerThird(x, d.batting.name.toUpperCase(), `${d.scoreText}  (${d.overs} ov)   CRR ${d.crr}`, d.batting);
        else if (b) lowerThird(x, b.name.toUpperCase(), `${b.runs} (${b.balls})   4s ${b.fours}   6s ${b.sixes}   SR ${b.strikeRate}`, d.batting);
        else lowerThird(x, 'BATTER', 'Waiting for the next batter', d.batting);
        break;
      }
      case 'BOWLER_CARD': {
        const b = d.bowler;
        if (d.bowlerHidden) lowerThird(x, d.bowling.name.toUpperCase(), `Bowling   ${d.batting.short} ${d.scoreText} (${d.overs} ov)`, d.bowling);
        else if (b) lowerThird(x, b.name.toUpperCase(), `${b.overs} ov   ${b.maidens} m   ${b.runs} r   ${b.wickets} w   Econ ${b.economy}`, d.bowling);
        else lowerThird(x, 'BOWLER', 'No bowler selected', d.bowling);
        break;
      }
      case 'PARTNERSHIP': {
        const ps = [d.striker, d.nonStriker].filter((v) => v != null);
        lowerThird(x, 'PARTNERSHIP', `${d.partnershipRuns} runs off ${d.partnershipBalls} balls` + '   ' + ps.map((b) => `  ${Text.shortName(b!.name)} ${b!.runs}`).join(''), d.batting);
        break;
      }
      case 'FALL_OF_WICKETS': {
        const f = d.fallOfWickets.join('   ');
        lowerThird(x, 'FALL OF WICKETS', f.trim() ? f : 'No wickets yet', d.batting);
        break;
      }
      case 'LAST_WICKET':
        lowerThird(x, 'LAST WICKET', d.lastWicket ?? 'No wickets yet', d.batting);
        break;
      case 'INNINGS_BREAK': {
        const rows: Row[] = [];
        if (d.target != null) rows.push(['Target', `${d.target}`]);
        else if (d.firstInningsSummary != null) rows.push(['Target', `${d.runs + 1}`]);
        rows.push(['Run rate', d.crr]);
        panel(x, 'INNINGS BREAK', d.firstInningsSummary ?? '', rows, true);
        break;
      }
      case 'MATCH_RESULT': {
        const rows: Row[] = [];
        if (d.firstInningsSummary != null) rows.push(['1st innings', d.firstInningsSummary]);
        rows.push(['Final', `${d.batting.short} ${d.runs}/${d.wickets} (${d.overs})`]);
        if (d.playerOfMatch != null) rows.push(['Player of the Match', d.playerOfMatch]);
        panel(x, 'RESULT', d.resultText ?? 'Match in progress', rows, true, null, true);
        break;
      }
      case 'PLAYER_OF_MATCH': {
        const card = arg != null ? d.playerCard(arg) : null;
        panel(x, 'PLAYER OF THE MATCH', d.playerOfMatch ?? 'Not selected yet', card ? card.lines.map((l) => [l.label, l.value] as Row) : [], false, null, true);
        break;
      }
      case 'PLAYER_STATS': {
        const card = arg != null ? d.playerCard(arg) : null;
        if (card == null) lowerThird(x, 'PLAYER', 'Select a player', null);
        else statsCard(x, card.name, card.lines);
        break;
      }
      case 'OFFICIALS': {
        const parts: string[] = [];
        if (d.umpires.length) parts.push(`Umpires: ${d.umpires.join(', ')}`);
        if (d.commentators.length) parts.push(`Commentary: ${d.commentators.join(', ')}`);
        const body = parts.join('   •   ');
        lowerThird(x, 'OFFICIALS', body.trim() ? body : 'Officials not entered', null);
        break;
      }
    }
    c.restore();
  },
};

function panel(x: Ctx, title: string, subtitle: string, rows: Row[], teams: boolean, footer: string | null = null, big = false) {
  const { c, t, d, w, h } = x;
  const margin = x.margin;
  const pw = Math.min(w - margin * 2, 1240);
  const ph = 200 + (teams ? 150 : 0) + rows.length * 64 + (footer != null ? 60 : 0);
  const l = (w - pw) / 2;
  const top = (h - ph) / 2 - (w > h ? 60 : 200);
  const rad = Math.min(t.radius, 20);
  c.fillRoundRect(l + 8, top + 12, l + pw + 8, top + ph + 12, rad, Colors.withAlpha(Colors.BLACK, 0.35));
  c.fillRoundRect(l, top, l + pw, top + ph, rad, t.panel);
  c.fillRect(l, top + 132, l + pw, top + 136, t.accent);
  c.fillGradientRect(l, top, l + pw, top + 132, Colors.withAlpha(t.accent, 0.22), Colors.withAlpha(t.accent, 0.04));
  x.text(title.toUpperCase(), l + pw / 2, top + 76, big ? 54 : 46, t.text, pw - 80, 'BLACK', 'CENTER');
  if (subtitle.trim()) x.text(subtitle, l + pw / 2, top + 116, 26, t.textMuted, pw - 80, 'BOLD', 'CENTER');
  let y = top + 172;
  if (teams) {
    const cy = y + 56;
    x.logo(d.teamA, l + pw * 0.28, cy, 52);
    x.logo(d.teamB, l + pw * 0.72, cy, 52);
    x.text(d.teamA.name, l + pw * 0.28, cy + 92, 28, t.text, pw * 0.36, 'BOLD', 'CENTER');
    x.text(d.teamB.name, l + pw * 0.72, cy + 92, 28, t.text, pw * 0.36, 'BOLD', 'CENTER');
    c.drawText('VS', l + pw / 2, cy + 16, x.ts(40), t.accent, 'BLACK', 'CENTER');
    y += 160;
  }
  rows.forEach(([k, v], i) => {
    if (i % 2 === 0) c.fillRect(l + 30, y - 4, l + pw - 30, y + 56, Colors.withAlpha(t.text, 0.05));
    x.text(k, l + 60, y + 38, 28, t.textMuted, pw * 0.4, 'BOLD');
    x.text(v, l + pw - 60, y + 38, 30, t.text, pw * 0.55, 'BLACK', 'RIGHT');
    y += 64;
  });
  if (footer != null) x.text(footer, l + pw / 2, top + ph - 26, 26, t.accent, pw - 80, 'BOLD', 'CENTER');
}

function xi(x: Ctx, team: TeamInfo, players: string[]) {
  const { c, t, w, h } = x;
  const portrait = w < h;
  const pw = Math.min(w - x.margin * 2, 1300);
  const perCol = portrait ? players.length : Math.trunc((players.length + 1) / 2);
  const ph = 170 + perCol * 56 + 30;
  const l = (w - pw) / 2;
  const top = (h - ph) / 2 - (portrait ? 150 : 40);
  const col = x.teamColor(team);
  const rad = Math.min(t.radius, 20);
  c.fillRoundRect(l, top, l + pw, top + ph, rad, t.panel);
  c.fillRoundRect(l, top, l + pw, top + 130, rad, col);
  c.fillRect(l, top + 110, l + pw, top + 130, col);
  x.logo(team, l + 80, top + 65, 44);
  x.text(team.name.toUpperCase(), l + 150, top + 64, 44, Colors.onColor(col), pw - 200, 'BLACK');
  x.text('PLAYING XI', l + 150, top + 104, 24, Colors.withAlpha(Colors.onColor(col), 0.8), 400, 'BOLD');
  const cols = portrait ? 1 : 2;
  const colW = (pw - 60) / cols;
  players.forEach((name, i) => {
    const ci = Math.trunc(i / Math.max(1, perCol));
    const ri = i % Math.max(1, perCol);
    const x0 = l + 30 + ci * colW;
    const y0 = top + 160 + ri * 56;
    c.fillRoundRect(x0 + 6, y0, x0 + 54, y0 + 44, 8, Colors.withAlpha(col, 0.9));
    c.drawText(`${i + 1}`, x0 + 30, y0 + 32, x.ts(24), Colors.onColor(col), 'BLACK', 'CENTER');
    x.text(name, x0 + 70, y0 + 33, 28, t.text, colW - 90, 'BOLD');
  });
}

function lowerThird(x: Ctx, title: string, body: string, team: TeamInfo | null) {
  const { c, t, w, h } = x;
  const margin = x.margin;
  const portrait = w < h;
  const lw = portrait ? w - margin * 2 : Math.min(1150, w - margin * 2);
  const l = margin;
  const bottom = h - margin - (portrait ? 420 : 190) - (t.style === 'TOURNAMENT_STACK' ? 40 : 0);
  const top = bottom - 120;
  const col = team ? x.teamColor(team) : t.accent;
  const rad = Math.min(t.radius, 14);
  c.fillRoundRect(l, top, l + lw, bottom, rad, t.panel);
  c.fillRect(l, top, l + 12, bottom, col);
  if (team) x.logo(team, l + 70, top + 60, 38);
  const tx = l + (team ? 130 : 40);
  x.text(title, tx, top + 52, 36, t.text, lw - (tx - l) - 30, 'BLACK');
  x.text(body, tx, top + 96, 28, t.textMuted, lw - (tx - l) - 30, 'BOLD');
}

function statsCard(x: Ctx, name: string, lines: PlayerStatLine[]) {
  const { c, t, w, h } = x;
  const margin = x.margin;
  const portrait = w < h;
  const cw = portrait ? w - margin * 2 : 620;
  const l = portrait ? margin : w - margin - cw;
  const ch = 110 + lines.length * 54;
  const top = portrait ? margin + 140 : (h - ch) / 2 - 80;
  const rad = Math.min(t.radius, 14);
  c.fillRoundRect(l, top, l + cw, top + ch, rad, t.panel);
  c.fillRoundRect(l, top, l + cw, top + 88, rad, t.accent);
  c.fillRect(l, top + 60, l + cw, top + 88, t.accent);
  x.text(name.toUpperCase(), l + 30, top + 58, 36, Colors.onColor(t.accent), cw - 60, 'BLACK');
  lines.forEach((ln, i) => {
    const y = top + 136 + i * 54;
    x.text(ln.label, l + 30, y, 26, t.textMuted, cw * 0.45, 'BOLD');
    x.text(ln.value, l + cw - 30, y, 28, t.text, cw * 0.5, 'BLACK', 'RIGHT');
  });
}
