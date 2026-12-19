// Full-screen TV scorecards: batting card, bowling card and match summary. All figures are real match data.
import { formatFixed } from '../util';
import { Colors } from './canvas';
import type { AirInnings, BroadcastData, TeamInfo } from './data';
import type { Ctx } from './scorebars';

export interface CardCue { type: 'MATCH_RESULT' | 'MATCH_SUMMARY' | 'BATTING_SCORECARD' | 'BOWLING_SCORECARD'; ms: number; arg: string | null }

const CARD_MS = 12_000;
/** The cards of one innings; score-only teams have no player rows to show. */
export function inningsCues(d: BroadcastData, index: number): CardCue[] {
  const inn = d.scorecards()[index];
  if (!inn) return [];
  const cues: CardCue[] = [];
  if (!inn.battersHidden) cues.push({ type: 'BATTING_SCORECARD', ms: CARD_MS, arg: `${index}` });
  if (!inn.bowlersHidden) cues.push({ type: 'BOWLING_SCORECARD', ms: CARD_MS, arg: `${index}` });
  return cues;
}
/** Everything a TV broadcast shows after a match: result, summary, then each innings. */
export function scorecardCues(d: BroadcastData): CardCue[] {
  const cues: CardCue[] = d.resultText ? [{ type: 'MATCH_RESULT', ms: CARD_MS, arg: null }] : [];
  if (d.scorecards().length) cues.push({ type: 'MATCH_SUMMARY', ms: CARD_MS, arg: null });
  d.scorecards().forEach((_, i) => cues.push(...inningsCues(d, i)));
  return cues;
}

/** Innings chosen by index; anything else means the latest innings. */
function pick(x: Ctx, arg: string | null): AirInnings | null {
  const all = x.d.scorecards();
  return (arg != null && /^\d{1,2}$/.test(arg) ? all[Number(arg)] : undefined) ?? all[all.length - 1] ?? null;
}

interface Frame { l: number; r: number; top: number; bottom: number; pw: number; portrait: boolean }

function frame(x: Ctx, height: number, team: TeamInfo | null, title: string, subtitle: string, right: string): Frame {
  const { c, t, w, h } = x;
  const portrait = w < h;
  const pw = Math.min(w - x.margin * 2, 1500);
  const l = (w - pw) / 2, r = l + pw;
  const ph = Math.min(height, h - x.margin * 2);
  const top = (h - ph) / 2, bottom = top + ph;
  const col = team ? x.teamColor(team) : t.accent;
  const on = Colors.onColor(col);
  const rad = Math.min(t.radius, 20);
  c.fillRoundRect(l, top, r, bottom, rad, t.panel);
  c.fillRoundRect(l, top, r, top + 110, rad, col);
  c.fillRect(l, top + 80, r, top + 110, col);
  if (team) x.logo(team, l + 70, top + 55, 38);
  const tx = l + (team ? 130 : 40);
  const rightW = right ? pw * 0.3 : 0;
  x.text(title.toUpperCase(), tx, top + 54, 42, on, r - tx - rightW - 50, 'BLACK');
  x.text(subtitle, tx, top + 92, 24, Colors.withAlpha(on, 0.85), r - tx - rightW - 50, 'BOLD');
  if (right) x.text(right, r - 36, top + 70, 46, on, rightW, 'BLACK', 'RIGHT');
  return { l, r, top, bottom, pw, portrait };
}

function empty(x: Ctx, title: string, message: string) {
  const f = frame(x, 260, null, title, x.d.title, '');
  x.text(message, f.l + f.pw / 2, f.top + 195, 32, x.t.text, f.pw - 80, 'BOLD', 'CENTER');
}

export function battingScorecard(x: Ctx, arg: string | null) {
  const { c, t } = x;
  const inn = pick(x, arg);
  if (!inn || inn.battersHidden) { empty(x, 'Batting', inn ? 'Player scores are not recorded for this team' : 'The match has not started'); return; }
  const rows: [string, string, string, string, boolean][] = inn.card.batting.map((b) => [b.name.replace(/\*$/, ''), b.dismissal, `${b.runs}${b.notOut ? '*' : ''}`, `${b.balls}`, b.notOut]);
  for (const name of inn.card.didNotBat) rows.push([name, 'did not bat', '', '', false]);
  const f0 = x.w < x.h;
  const rowH = Math.min(f0 ? 76 : 56, (x.h - x.margin * 2 - 270) / Math.max(1, rows.length));
  const f = frame(x, 270 + rows.length * rowH, inn.batting, inn.card.teamName, `${inn.card.title}  ·  BATTING`, inn.card.total);
  const size = Math.min(29, rowH * 0.56);
  const runsX = f.r - 130, ballsX = f.r - 40, outX = f.l + f.pw * 0.4;
  x.text('RUNS', runsX, f.top + 142, 20, t.textMuted, 90, 'BOLD', 'RIGHT');
  x.text('BALLS', ballsX, f.top + 142, 20, t.textMuted, 80, 'BOLD', 'RIGHT');
  rows.forEach(([name, out, runs, balls, notOut], i) => {
    const y = f.top + 155 + i * rowH, base = y + rowH * 0.5 + size * 0.36;
    if (notOut) c.fillRect(f.l + 18, y + 1, f.r - 18, y + rowH - 1, Colors.withAlpha(t.accent, 0.22));
    else if (i % 2 === 0) c.fillRect(f.l + 18, y, f.r - 18, y + rowH, Colors.withAlpha(t.text, 0.05));
    const dnb = out === 'did not bat';
    x.text(name, f.l + 36, base, size, dnb ? t.textMuted : t.text, outX - f.l - 56, 'BLACK');
    x.text(out, outX, base, size * 0.82, t.textMuted, runsX - outX - 100, 'BOLD');
    x.text(runs, runsX, base, size * 1.08, t.text, 90, 'BLACK', 'RIGHT');
    x.text(balls, ballsX, base, size * 0.9, t.textMuted, 70, 'BOLD', 'RIGHT');
  });
  const fy = f.bottom - 100;
  c.fillRect(f.l + 18, fy, f.r - 18, fy + 3, t.accent);
  x.text(`EXTRAS  ${inn.card.extras}`, f.l + 36, fy + 60, 27, t.text, f.pw * 0.55, 'BOLD');
  x.text(`RUN RATE  ${formatFixed(inn.card.runRate, 2)}`, f.r - 36, fy + 60, 27, t.text, f.pw * 0.35, 'BLACK', 'RIGHT');
}

export function bowlingScorecard(x: Ctx, arg: string | null) {
  const { c, t } = x;
  const inn = pick(x, arg);
  if (!inn || inn.bowlersHidden) { empty(x, 'Bowling', inn ? 'Player figures are not recorded for this team' : 'The match has not started'); return; }
  const rows = inn.card.bowling;
  const portrait = x.w < x.h;
  const fow = inn.card.fallOfWickets.map((s) => s.split(' ')[0]);
  const rowH = Math.min(portrait ? 76 : 60, (x.h - x.margin * 2 - 300) / Math.max(1, rows.length));
  const f = frame(x, 300 + Math.max(1, rows.length) * rowH, inn.bowling, inn.bowling.name, `${inn.card.title}  ·  BOWLING`, '');
  const size = Math.min(30, rowH * 0.54);
  const step = portrait ? 96 : 130;
  const cols = ['O', 'M', 'R', 'W', 'ECON'];
  const colX = (i: number) => f.r - 40 - (cols.length - 1 - i) * step;
  cols.forEach((k, i) => x.text(k, colX(i), f.top + 146, 21, t.textMuted, step - 12, 'BOLD', 'RIGHT'));
  if (!rows.length) x.text('No overs bowled yet', f.l + 36, f.top + 200, 28, t.textMuted, f.pw - 80, 'BOLD');
  rows.forEach((b, i) => {
    const y = f.top + 160 + i * rowH, base = y + rowH * 0.5 + size * 0.36;
    if (i % 2 === 0) c.fillRect(f.l + 18, y, f.r - 18, y + rowH, Colors.withAlpha(t.text, 0.05));
    x.text(b.name, f.l + 36, base, size, t.text, colX(0) - f.l - 110, 'BLACK');
    [b.overs, `${b.maidens}`, `${b.runs}`, `${b.wickets}`, formatFixed(b.economy, 2)].forEach((v, k) =>
      x.text(v, colX(k), base, size, k === 3 ? t.accent : t.text, step - 12, k === 3 ? 'BLACK' : 'BOLD', 'RIGHT'));
  });
  const fy = f.bottom - 122;
  c.fillRect(f.l + 18, fy, f.r - 18, fy + 3, t.accent);
  x.text('FALL OF WICKETS', f.l + 36, fy + 44, 21, t.textMuted, 400, 'BOLD');
  x.text(fow.length ? fow.join('    ') : 'No wickets', f.l + 36, fy + 86, 27, t.text, f.pw - 72, 'BLACK');
}

/** Both innings on one plate with the leading performers, as shown at the end of a match. */
export function matchSummary(x: Ctx) {
  const { c, t, d } = x;
  const all = d.scorecards();
  if (!all.length) { empty(x, 'Match summary', 'The match has not started'); return; }
  const shown = all.slice(-4);
  const lines = shown.length > 2 ? 2 : 3;
  const portrait = x.w < x.h;
  const rowH = 50;
  const blockH = 84 + lines * rowH * (portrait ? 2 : 1) + 18;
  const f = frame(x, 110 + 20 + shown.length * blockH + 84, null, d.title, [d.tournament, d.venue].filter((v) => v.trim()).join('  ·  ') || 'Match summary', '');
  shown.forEach((inn, i) => {
    const y = f.top + 130 + i * blockH;
    const col = x.teamColor(inn.batting), on = Colors.onColor(col);
    c.fillRect(f.l + 18, y, f.r - 18, y + 62, col);
    x.text(inn.card.teamName.toUpperCase(), f.l + 40, y + 43, 34, on, f.pw * 0.55, 'BLACK');
    x.text(inn.card.total, f.r - 40, y + 43, 34, on, f.pw * 0.35, 'BLACK', 'RIGHT');
    const bat = inn.battersHidden ? [] : [...inn.card.batting].sort((a, b) => b.runs - a.runs || a.balls - b.balls).slice(0, lines);
    const bowl = inn.bowlersHidden ? [] : [...inn.card.bowling].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs).slice(0, lines);
    const half = portrait ? f.pw - 36 : (f.pw - 36) / 2;
    bat.forEach((b, k) => {
      const base = y + 102 + k * rowH;
      x.text(b.name.replace(/\*$/, ''), f.l + 40, base, 27, t.text, half - 200, 'BOLD');
      x.text(`${b.runs}${b.notOut ? '*' : ''} (${b.balls})`, f.l + 18 + half - 24, base, 27, t.text, 150, 'BLACK', 'RIGHT');
    });
    bowl.forEach((b, k) => {
      const x0 = portrait ? f.l + 18 : f.l + 18 + half;
      const base = y + 102 + (k + (portrait ? lines : 0)) * rowH;
      x.text(b.name, x0 + 22, base, 27, t.textMuted, half - 210, 'BOLD');
      x.text(`${b.wickets}-${b.runs} (${b.overs})`, x0 + half - 22, base, 27, t.accent, 170, 'BLACK', 'RIGHT');
    });
  });
  x.text(d.resultText ?? d.equation ?? 'Match in progress', f.l + f.pw / 2, f.bottom - 32, 32, t.accent, f.pw - 80, 'BLACK', 'CENTER');
}
