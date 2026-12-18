import { Colors, Ease } from './canvas';
import type { Ctx } from './scorebars';
import type { EventAnimation } from './animations';

/** Original compact TV strip, informed by the supplied live-broadcast reference. */
export function leagueScorebar(x: Ctx) {
  const { c, d, s, t, w, h } = x;
  const l = x.margin, r = w - x.margin, width = r - l;
  const bottom = h - x.margin, top = bottom - 106;
  const a = l + width * .28, b = l + width * .57, mid = l + width * .72;
  const bat = Colors.darken(x.teamColor(d.batting), .45);
  const bowl = Colors.darken(x.teamColor(d.bowling), .4);
  c.fillGradientRect(l, top, a, bottom - 28, bat, Colors.darken(bat, .35));
  c.fillGradientRect(a, top, b, bottom - 28, Colors.darken(bat, .15), t.panel);
  c.fillRect(b, top, mid, bottom - 28, 0xff080d18);
  c.fillGradientRect(mid, top, r, bottom - 28, t.panel, bowl);
  c.fillRect(l, top, r, top + 2, t.accent);
  c.fillRect(l, bottom - 28, r, bottom, t.panel);
  x.logo(d.batting, l + 44, top + 38, 29);
  x.text(d.batting.short, l + 86, top + 33, 29, Colors.WHITE, 96, 'BLACK');
  x.text(`v ${d.bowling.short}`, l + 86, top + 61, 19, 0xffd8dce8, 100);
  x.text(d.scoreText, a - 104, top + 47, 43, 0xffffd776, width * .13, 'BLACK', 'RIGHT');
  x.text(d.overs, a - 18, top + 31, 27, Colors.WHITE, 78, 'BLACK', 'RIGHT');
  x.text('OVERS', a - 18, top + 58, 15, 0xffcdd4e0, 78, 'BOLD', 'RIGHT');
  if (s.showBatters) [d.striker, d.nonStriker].forEach((player, i) => {
    if (!player) return;
    const y = top + 30 + i * 31;
    if (player.onStrike) c.fillPolygon([a + 15, y - 14, a + 27, y - 8, a + 15, y - 2], Colors.WHITE);
    x.text(player.name, a + 36, y, 24, Colors.WHITE, b - a - 165);
    x.text(`${player.runs}`, b - 65, y, 26, Colors.WHITE, 66, 'BLACK', 'RIGHT');
    x.text(`${player.balls}`, b - 20, y, 20, 0xffcdd4e0, 40, 'BOLD', 'RIGHT');
  });
  const metric = d.target != null ? `TARGET ${d.target}` : `CRR ${d.crr}`;
  x.text(metric, (b + mid) / 2, top + 29, 21, t.accent, mid - b - 26, 'BLACK', 'CENTER');
  x.text(d.rrr != null ? `RRR ${d.rrr}` : d.inningsLabel.toUpperCase(), (b + mid) / 2, top + 59, 19, Colors.WHITE, mid - b - 26, 'BOLD', 'CENTER');
  x.logo(d.bowling, r - 44, top + 38, 29);
  if (s.showBowler && d.bowler) {
    x.text(d.bowler.name, mid + 20, top + 30, 23, Colors.WHITE, r - mid - 220);
    x.text(d.bowler.figures, r - 90, top + 30, 27, Colors.WHITE, 100, 'BLACK', 'RIGHT');
    x.text(`${d.bowler.overs} OV   ECON ${d.bowler.economy}`, mid + 20, top + 60, 19, 0xffd8dce8, r - mid - 110);
  } else x.text(d.bowling.name, mid + 20, top + 45, 24, Colors.WHITE, r - mid - 110);
  const info = s.showEquation ? d.resultText ?? d.equation ?? (d.tournament || d.title) : d.tournament || d.title;
  x.text(`CRR ${d.crr}   |   ${info}`, l + 18, bottom - 8, 17, 0xffe7eaf1, width * .66);
  if (s.showThisOver) {
    x.text('LAST 6', r - 375, bottom - 8, 15, t.textMuted, 80);
    let left = r - 286;
    for (const ball of d.lastSix.slice(-6)) {
      c.fillRoundRect(left, bottom - 24, left + 39, bottom - 4, 2, x.ballColor(ball));
      x.text(ball, left + 19.5, bottom - 8, 15, x.ballTextColor(ball), 35, 'BLACK', 'CENTER');
      left += 44;
    }
  }
  x.freeHitTag(l, top - 8);
}

/** Layered event sting. Camera remains visible at left. */
export function leagueEvent(x: Ctx, event: EventAnimation, p: number) {
  const { c, d, w, h, t } = x;
  const portrait = w < h;
  const l = portrait ? x.margin : w * .42, r = w - x.margin;
  const top = portrait ? h * .22 : h * .14, bottom = portrait ? h * .61 : h * .77;
  const width = r - l, height = bottom - top;
  const team = Colors.darken(x.teamColor(d.batting), .55);
  const accent = event.type === 'WICKET' ? 0xffff566e : event.type === 'FOUR' ? 0xff63c5ff : 0xff60dfd0;
  c.fillGradientPolygon([l + 70, top, r, top, r, bottom, l, bottom], team, 0xff10162e, l, top, r, bottom);
  // Large angular facets carry the team colour without using any official league artwork.
  c.fillPolygon([l + width * .28, top, l + width * .57, top, r - width * .1, bottom, l + width * .47, bottom], Colors.withAlpha(x.teamColor(d.batting), .28));
  const cx = l + width * .57, cy = top + height * .42;
  const radius = Math.min(width * .29, height * .36);
  const unfold = Math.min(1, p * 6);
  for (let i = 0; i < 12; i++) {
    const angle = i * Math.PI / 6 + .12;
    const ux = Math.cos(angle), uy = Math.sin(angle), vx = -uy, vy = ux;
    const start = radius * 1.03, end = radius * (1.27 + (i % 3) * .15) * (.65 + unfold * .35);
    const thickness = i % 2 ? 7 : 15;
    c.fillPolygon([cx + ux * start + vx * thickness, cy + uy * start + vy * thickness,
      cx + ux * end + vx * thickness, cy + uy * end + vy * thickness,
      cx + ux * (end + 16) - vx * thickness, cy + uy * (end + 16) - vy * thickness,
      cx + ux * start - vx * thickness, cy + uy * start - vy * thickness], i % 3 === 0 ? t.accent : Colors.withAlpha(accent, i % 2 ? .5 : .9));
  }
  // Staged reveal: medallion settles first, then the label plate wipes in, then the detail line fades up.
  // Only transform/alpha/clip change, so nothing else on screen moves while the sting plays.
  const medal = Ease.outBack(Ease.seg(p, 0.02, 0.14));
  // The disc grows by radius; the numeral is never scaled (scaling text makes glyphs shimmer).
  c.save();
  c.multiplyAlpha(Ease.seg(p, 0.02, 0.07));
  const grow = .85 + .15 * Math.min(1, medal);
  c.fillCircle(cx, cy, radius * grow, 0xff080e1c);
  c.fillCircle(cx, cy, radius * grow - 7, accent);
  c.fillCircle(cx, cy, radius * grow - 12, 0xfff3f5fb);
  const numeral = ({ SIX: '6', FOUR: '4', WICKET: 'W', FIFTY: '50', HUNDRED: '100', FIVE_WICKETS: '5' } as Record<string, string>)[event.type] ?? '';
  x.text(numeral || event.headline, cx, cy + radius * .55, numeral ? radius * 1.55 : 45, team, radius * 1.65, 'BLACK', 'CENTER');
  c.restore();
  const labelTop = top + height * .78;
  const reveal = Ease.outQuart(Ease.seg(p, 0.08, 0.2));
  c.save();
  c.clipRect(l, labelTop - 40, l + (r - l) * reveal, labelTop + 40);
  c.fillPolygon([l + 30, labelTop - 35, r - 24, labelTop - 35, r - 45, labelTop + 35, l + 9, labelTop + 35], accent);
  x.text(event.headline, l + width * .5, labelTop + 18, 47, 0xff081525, width - 100, 'BLACK', 'CENTER');
  c.restore();
  c.save();
  c.multiplyAlpha(Ease.seg(p, 0.16, 0.26));
  x.text(event.detail || d.batting.name, l + width * .5, bottom - 18, 23, Colors.WHITE, width - 80, 'BOLD', 'CENTER');
  c.restore();
}

/** Batting table and over-by-over bars share one framed analysis plate. All figures are real match data. */
export function inningsAnalysis(x: Ctx) {
  const { c, d, w, h, t } = x;
  const data = d.inningsAnalysis();
  const l = w * .09, r = w * .91, top = h * .12, bottom = h * .84;
  const width = r - l, accent = x.teamColor(d.batting);
  const panel = Colors.darken(accent, .8);
  // Outer rails and bevels frame the analysis without a borrowed stadium or broadcast asset.
  c.fillPolygon([l - 25, top - 15, r + 25, top - 15, r + 50, bottom + 14, l - 50, bottom + 14], 0xffb4bcc8);
  c.fillPolygon([l - 15, top - 8, r + 15, top - 8, r + 39, bottom + 6, l - 39, bottom + 6], 0xff080d18);
  c.fillGradientRect(l, top, r, bottom, panel, 0xff090e19);
  c.fillPolygon([l - 39, top + 20, l - 20, top + 20, l - 5, bottom - 20, l - 28, bottom - 20], accent);
  c.fillPolygon([r + 20, top + 20, r + 39, top + 20, r + 28, bottom - 20, r + 5, bottom - 20], accent);
  c.fillGradientRect(l, top, r, top + 116, 0xfff5f6fa, 0xffdce1e8);
  x.logo(d.batting, l + 64, top + 56, 39);
  x.text(d.batting.name.toUpperCase(), l + 125, top + 51, 40, 0xff101725, width - 160, 'BLACK');
  x.text(d.tossText ?? d.inningsLabel, l + 125, top + 88, 22, 0xff3e4959, width - 160);
  c.fillRect(l, top + 112, r, top + 116, accent);
  const split = l + width * .51, contentTop = top + 161, footer = bottom - 66;
  x.text('BATTING', l + 30, contentTop - 12, 18, t.textMuted, 160);
  x.text('R', split - 88, contentTop - 12, 18, t.textMuted, 36, 'BOLD', 'RIGHT');
  x.text('B', split - 28, contentTop - 12, 18, t.textMuted, 36, 'BOLD', 'RIGHT');
  const batters = data?.batters ?? [];
  const rowHeight = Math.min(48, (footer - contentTop - 12) / Math.max(11, batters.length));
  batters.forEach((b, i) => {
    const y = contentTop + i * rowHeight;
    if (b.active) c.fillGradientRect(l + 18, y, split - 10, y + rowHeight - 2, Colors.darken(accent, .1), Colors.darken(accent, .55));
    else c.strokeLine(l + 25, y + rowHeight - 1, split - 20, y + rowHeight - 1, 1, 0xff283041);
    x.text(b.name.toUpperCase() + (b.active ? '*' : ''), l + 30, y + rowHeight * .72, 25, Colors.WHITE, split - l - 175);
    x.text(`${b.runs}`, split - 88, y + rowHeight * .72, 27, Colors.WHITE, 70, 'BLACK', 'RIGHT');
    x.text(`${b.balls}`, split - 28, y + rowHeight * .72, 22, 0xffced3df, 50, 'BOLD', 'RIGHT');
  });
  if (!batters.length) x.text(d.battersHidden ? 'TEAM SCORE ONLY' : 'INNINGS NOT STARTED', l + 30, contentTop + 55, 25, t.textMuted, split - l - 60);
  c.strokeLine(split, contentTop - 34, split, footer - 10, 2, Colors.withAlpha(Colors.WHITE, .2));
  const overs = (data?.overs ?? []).slice(-20);
  const graphL = split + 64, graphR = r - 34, graphW = graphR - graphL;
  const max = Math.ceil(Math.max(8, ...overs.map((o) => o.runs)) / 4) * 4;
  x.text((data?.overs.length ?? 0) > 20 ? 'LAST 20 OVERS · RUNS' : 'OVER BY OVER · RUNS', graphL, contentTop - 12, 18, t.textMuted, graphW);
  for (let tick = 0; tick <= 4; tick++) {
    const gx = graphL + graphW * tick / 4;
    c.strokeLine(gx, contentTop + 17, gx, footer - 22, 1, 0xff293143);
    x.text(`${Math.round(max * tick / 4)}`, gx, contentTop + 8, 14, t.textMuted, 35, 'BOLD', 'CENTER');
  }
  const gh = (footer - contentTop - 46) / Math.max(20, overs.length);
  overs.forEach((o, i) => {
    const y = contentTop + 23 + i * gh, end = graphL + graphW * o.runs / max;
    x.text(`${o.number}`, graphL - 18, y + gh * .75, 16, Colors.WHITE, 30, 'BOLD', 'RIGHT');
    if (o.runs > 0) c.fillGradientRect(graphL, y + 2, Math.max(graphL + 2, end), y + gh - 3, o.wickets ? accent : t.accent, Colors.lighten(o.wickets ? accent : t.accent, .2));
    for (let wicket = 0; wicket < o.wickets; wicket++) c.fillCircle(Math.min(graphR - 5, end + 9 + wicket * 13), y + gh / 2, 4.5, Colors.WHITE);
  });
  c.fillGradientRect(l, footer, r, bottom, 0xff273042, 0xff090e18);
  c.fillRect(l, footer, r, footer + 2, 0xffb4bcc8);
  x.text(`RUN RATE ${d.crr}`, l + 26, bottom - 21, 25, Colors.WHITE, width * .3);
  c.fillGradientRect(l + width * .4, footer - 6, l + width * .6, bottom + 7, accent, Colors.darken(accent, .45));
  x.text(d.scoreText, l + width * .5, bottom - 15, 43, Colors.WHITE, width * .18, 'BLACK', 'CENTER');
  x.text(`OVERS ${d.overs}    EXTRAS ${data?.extras ?? 0}`, r - 26, bottom - 21, 25, Colors.WHITE, width * .36, 'BOLD', 'RIGHT');
}
