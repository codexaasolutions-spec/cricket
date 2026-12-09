// Port of overlay/Scorebars.kt — Ctx helpers and one renderer per ScorebarStyle plus the portrait layout.
// All coordinates are design space: 1920 wide for landscape output, 1080 wide for portrait.
import { Colors, Text, type Align, type FontWeight, type OverlayCanvas } from './canvas';
import type { Theme } from './theme';
import type { BatterLine, BroadcastData, TeamInfo } from './data';
import type { GraphicsSettings } from './settings';

export class Ctx {
  constructor(readonly c: OverlayCanvas, readonly t: Theme, readonly d: BroadcastData, readonly s: GraphicsSettings, readonly w: number, readonly h: number) {}

  get margin(): number { return Math.min(this.w, this.h) * this.s.safeArea; }
  ts(size: number): number { return size * this.s.textScale; }
  teamColor(team: TeamInfo): number { return this.s.teamColorOverrides[team.id] ?? team.primary; }

  text(str: string, x: number, y: number, size: number, color: number, maxW: number, weight: FontWeight = 'BOLD', align: Align = 'LEFT') {
    Text.fit(this.c, str, x, y, this.ts(size), color, maxW, weight, align);
  }

  /** Parallelogram slanted on both sides (slant > 0 leans right). */
  slantRect(l: number, top: number, r: number, b: number, slant: number, color: number, leftSlant = true, rightSlant = true) {
    const ls = leftSlant ? slant : 0;
    const rs = rightSlant ? slant : 0;
    this.c.fillPolygon([l + ls, top, r, top, r - rs, b, l, b], color);
  }

  ballColor(label: string): number {
    const t = this.t;
    if (label.endsWith('W') || label === 'W') return t.wicket;
    if (label === '6' || label.endsWith('+6')) return t.six;
    if (label === '4' || label.endsWith('+4')) return t.four;
    if (label.includes('Wd') || label.startsWith('Nb')) return t.extra;
    if (label === '0') return Colors.withAlpha(t.textMuted, 0.35);
    return Colors.withAlpha(t.text, 0.22);
  }

  ballTextColor(label: string): number {
    const bg = this.ballColor(label);
    return Colors.alpha(bg) < 140 ? this.t.text : Colors.onColor(bg);
  }

  /** Row of this-over balls as chips. Returns the x after the last chip. */
  overDots(x: number, cy: number, r: number, maxW: number, outlined = false, rounded = true): number {
    const { c, t, d } = this;
    const balls = d.thisOver.slice(-10);
    if (balls.length === 0) {
      this.text('New over', x, cy + this.ts(9), 22, t.textMuted, maxW, 'BOLD');
      return x;
    }
    // left edge of the next chip; each chip is centred on left + its half width (wide chips never overlap neighbours)
    let left = x;
    let cx = x;
    const gap = r * 0.35;
    for (const b of balls) {
      const wide = c.measureText(b, this.ts(r * 0.9), 'BLACK') > r * 1.5;
      const chipW = wide ? Math.max(r, r * 0.6 + c.measureText(b, this.ts(r * 0.8), 'BLACK') / 2) : r;
      cx = left + chipW;
      if (cx + chipW - x > maxW) break;
      const col = this.ballColor(b);
      if (rounded && !wide) {
        if (outlined) { c.fillCircle(cx, cy, r, col); c.fillCircle(cx, cy, r * 0.8, t.panel); }
        else c.fillCircle(cx, cy, r, col);
      } else {
        c.fillRoundRect(cx - chipW, cy - r, cx + chipW, cy + r, rounded ? r : 4, col);
        if (outlined) c.fillRoundRect(cx - chipW + r * 0.2, cy - r * 0.8, cx + chipW - r * 0.2, cy + r * 0.8, rounded ? r * 0.8 : 3, t.panel);
      }
      const tc = outlined ? (Colors.alpha(col) < 140 ? t.text : col) : this.ballTextColor(b);
      c.drawText(b, cx, cy + this.ts(r * 0.34), this.ts(wide ? r * 0.8 : r * 0.95), tc, 'BLACK', 'CENTER');
      left = cx + chipW + gap;
    }
    return left;
  }

  /** Team logo, or a monogram disc in the team colour when no logo was uploaded. */
  logo(team: TeamInfo, cx: number, cy: number, r: number) {
    const { c } = this;
    if (team.logoKey != null && c.drawImage(team.logoKey, cx - r, cy - r, cx + r, cy + r)) return;
    const col = this.teamColor(team);
    c.fillCircle(cx, cy, r, Colors.lighten(col, 0.15));
    c.fillCircle(cx, cy, r * 0.88, col);
    c.drawText(team.short.slice(0, 3), cx, cy + r * 0.3, r * 0.82, Colors.onColor(col), 'BLACK', 'CENTER');
  }

  batterText(b: BatterLine | null): [string, string] {
    return b == null ? ['—', ''] : [b.name + (b.onStrike ? ' *' : ''), `${b.runs} (${b.balls})`];
  }

  freeHitTag(x: number, bottom: number) {
    if (!this.d.freeHit) return;
    const { c, t } = this;
    const label = 'FREE HIT';
    const w = c.measureText(label, this.ts(30), 'BLACK') + 40;
    c.fillRoundRect(x, bottom - 46, x + w, bottom, 6, t.extra);
    c.drawText(label, x + w / 2, bottom - 13, this.ts(30), Colors.onColor(t.extra), 'BLACK', 'CENTER');
  }

  titleBug() {
    const { c, t, d, s, w, h } = this;
    if (!s.showTitleBug || (t.style === 'TOURNAMENT_STACK' && w > h)) return;
    const m = this.margin;
    const rightSide = t.style === 'CORNER_BUG' && w > h;
    const title = d.tournament.trim() ? d.tournament : d.title;
    const sub = `${d.teamA.short} v ${d.teamB.short}  •  ${d.inningsLabel}`;
    const w1 = c.measureText(title, this.ts(24), 'BLACK');
    const w2 = c.measureText(sub, this.ts(20), 'BOLD');
    const width = Math.min(Math.max(w1, w2) + 48, w * 0.45);
    const r = Math.min(t.radius, 12);
    const l = rightSide ? w - m - width : m;
    c.fillRoundRect(l, m, l + width, m + 78, r, t.panel);
    c.fillRect(l, m, l + 8, m + 78, t.accent);
    this.text(title, l + 24, m + 34, 24, t.text, width - 36, 'BLACK');
    this.text(sub, l + 24, m + 64, 20, t.textMuted, width - 36, 'BOLD');
  }

  equationOrRates(): string {
    const { d, s } = this;
    if (s.showEquation && d.equation != null) return d.equation;
    if (d.target != null && d.rrr != null) return `TARGET ${d.target}  •  RRR ${d.rrr}`;
    if (d.resultText != null) return d.resultText;
    return `CRR ${d.crr}`;
  }
}

const removeSuffix = (s: string, suf: string) => (s.endsWith(suf) ? s.slice(0, -suf.length) : s);

export const Scorebars = {
  draw(x: Ctx) {
    if (!x.s.showScorebar) return;
    if (x.w < x.h) { portrait(x); return; }
    if (x.t.id === 'broadcast_navy') { broadcastNavy(x); return; }
    switch (x.t.style) {
      case 'ANGLED_BAR': return angled(x);
      case 'FLOATING_GLASS': return glass(x);
      case 'TWO_TIER': return twoTier(x);
      case 'CENTER_PLATE': return centerPlate(x);
      case 'SEGMENTED_SLANT': return segmented(x);
      case 'CORNER_BUG': return cornerBug(x);
      case 'NEON_BAR': return neon(x);
      case 'TOURNAMENT_STACK': return tournament(x);
    }
  },
};

/** Original Pocket identity. All values use the live snapshot, including every delivery chip. */
function broadcastNavy(x: Ctx) {
  const { c, t, d, s, w, h } = x;
  const l = x.margin, r = w - x.margin, width = r - l;
  const bottom = h - x.margin, top = bottom - 154;
  const scoreEnd = l + width * .31, playerEnd = l + width * .67;
  c.fillRect(l, top, r, bottom, t.panel);
  c.fillRect(l, top, r, top + 4, t.accent);
  c.fillRect(l, top + 4, scoreEnd, top + 104, t.scoreBg);
  c.fillRect(l, top + 4, l + 7, top + 104, x.teamColor(d.batting));
  x.logo(d.batting, l + 45, top + 52, 25);
  x.text(d.batting.short, l + 84, top + 40, 25, t.scoreText, 120, 'BLACK');
  x.text(`v ${d.bowling.short}`, l + 84, top + 74, 22, t.scoreText, 120);
  x.text(d.scoreText, scoreEnd - 174, top + 70, 57, t.scoreText, width * .17, 'BLACK', 'RIGHT');
  x.text(d.overs, scoreEnd - 22, top + 47, 33, t.scoreText, 130, 'BLACK', 'RIGHT');
  x.text(`/ ${d.maxOvers} OV`, scoreEnd - 22, top + 77, 18, t.scoreText, 130, 'BOLD', 'RIGHT');
  if (s.showBatters) {
    [d.striker, d.nonStriker].forEach((b, i) => {
      if (!b) return;
      const y = top + 40 + i * 43;
      if (b.onStrike) c.fillPolygon([scoreEnd + 19, y - 16, scoreEnd + 29, y - 9, scoreEnd + 19, y - 2], t.accent);
      x.text(b.name, scoreEnd + 40, y, 27, b.onStrike ? t.text : t.textMuted, playerEnd - scoreEnd - 185);
      x.text(`${b.runs} (${b.balls})`, playerEnd - 22, y, 28, t.text, 140, 'BLACK', 'RIGHT');
    });
  }
  c.fillRect(playerEnd, top + 20, playerEnd + 1, top + 85, t.panelAlt);
  if (s.showBowler && d.bowler) {
    x.text(d.bowler.name, playerEnd + 24, top + 40, 26, t.text, r - playerEnd - 210);
    x.text(`${d.bowler.figures} (${d.bowler.overs})`, r - 22, top + 40, 25, t.text, 180, 'BLACK', 'RIGHT');
    x.text(`ECON ${d.bowler.economy}`, playerEnd + 24, top + 79, 20, t.textMuted, r - playerEnd - 48);
  }
  c.fillRect(l, top + 104, r, bottom, t.panelAlt);
  const rates = `CRR ${d.crr}${d.rrr != null ? `   RRR ${d.rrr}` : ''}${d.target != null ? `   TARGET ${d.target}` : ''}`;
  x.text(rates, l + 20, bottom - 17, 22, t.text, width * .32);
  if (s.showEquation) x.text(d.resultText ?? d.equation ?? d.inningsLabel.toUpperCase(), l + width * .34, bottom - 17, 22, t.accent, width * .36);
  if (s.showThisOver) {
    x.text('LAST 6', r - 420, bottom - 17, 17, t.textMuted, 85);
    let left = r - 318;
    for (const ball of d.lastSix.slice(-6)) {
      c.fillRoundRect(left, bottom - 38, left + 44, bottom - 7, 3, x.ballColor(ball));
      x.text(ball, left + 22, bottom - 16, 19, x.ballTextColor(ball), 40, 'BLACK', 'CENTER');
      left += 49;
    }
  }
  x.freeHitTag(l, top - 10);
}

/* 1. International Modern — white angled bar, navy score block, team-colour wedge. */
function angled(x: Ctx) {
  const { c, t, d, s, w, h } = x;
  const bottom = h - x.margin - 6;
  const top = bottom - 108;
  const l = x.margin + 24;
  const r = w - x.margin - 24;
  const sl = t.slant;
  c.fillRoundRect(l + 6, top + 8, r + 6, bottom + 8, 4, Colors.withAlpha(Colors.BLACK, 0.25));
  c.fillRect(l, top, r, bottom, t.panel);
  const team = x.teamColor(d.batting);
  x.slantRect(l, top, l + 190, bottom, sl, team, false);
  c.drawText(d.batting.short, l + 85, top + 70, x.ts(44), Colors.onColor(team), 'BLACK', 'CENTER');
  x.slantRect(l + 165, top, l + 560, bottom, sl, t.scoreBg);
  c.drawText(d.scoreText, l + 215, top + 74, x.ts(64), t.scoreText, 'BLACK');
  const sw = c.measureText(d.scoreText, x.ts(64), 'BLACK');
  x.text(d.overs, l + 230 + sw, top + 56, 32, t.scoreText, 140, 'BOLD');
  x.text(`OVERS (${d.maxOvers})`, l + 230 + sw, top + 84, 18, Colors.withAlpha(t.scoreText, 0.7), 160, 'BOLD');
  const bx = l + 590;
  const colW = 440;
  if (s.showBatters) {
    [d.striker ?? d.nonStriker, d.striker != null ? d.nonStriker : null].forEach((b, i) => {
      const y = top + 46 + i * 46;
      if (b?.onStrike === true) c.fillPolygon([bx, y - 22, bx + 14, y - 13, bx, y - 4], t.accent);
      const [n, sc] = x.batterText(b);
      x.text(removeSuffix(n, ' *'), bx + 24, y, 30, t.text, colW - 150, b?.onStrike === true ? 'BLACK' : 'BOLD');
      x.text(sc, bx + colW, y, 30, t.text, 140, 'BLACK', 'RIGHT');
    });
  }
  c.fillRect(bx + colW + 26, top + 18, bx + colW + 28, bottom - 18, Colors.withAlpha(t.textMuted, 0.4));
  const ox = bx + colW + 54;
  const eqW = 330;
  const ow = r - eqW - ox - 30;
  if (s.showBowler && d.bowler) {
    const bw = d.bowler;
    x.text(bw.name, ox, top + 46, 28, t.text, ow - 150, 'BOLD');
    x.text(`${bw.figures}  ${bw.overs}`, ox + ow, top + 46, 28, t.text, 150, 'BLACK', 'RIGHT');
  }
  if (s.showThisOver) x.overDots(ox, top + 80, 17, ow);
  x.slantRect(r - eqW, top, r, bottom, sl, t.accent, true, false);
  const eq = x.equationOrRates();
  const idx = eq.indexOf(' from ');
  const lines = eq.length > 22 && idx >= 0 ? [eq.slice(0, idx), 'from ' + eq.slice(idx + 6)] : [eq];
  lines.forEach((line, i) => {
    x.text(line, r - eqW / 2 + 10, top + (lines.length === 1 ? 66 : 48 + i * 36), lines.length === 1 ? 28 : 26, Colors.onColor(t.accent), eqW - 60, 'BLACK', 'CENTER');
  });
  x.freeHitTag(l + 590, top - 10);
}

/* 2. Premium Dark — floating rounded glass panel with gold hairlines and columns. */
function glass(x: Ctx) {
  const { c, t, d, s, w, h } = x;
  const width = 1560;
  const l = (w - width) / 2;
  const r = l + width;
  const bottom = h - x.margin - 10;
  const top = bottom - 164;
  const rad = t.radius;
  c.fillRoundRect(l, top, r, bottom, rad, t.panel);
  c.fillRect(l + rad, top, r - rad, top + 2, t.accent);
  x.text(`${d.batting.short}  v  ${d.bowling.short}`, l + 36, top + 38, 20, t.accent, 300, 'BOLD');
  c.drawText(d.scoreText, l + 36, top + 100, x.ts(58), t.text, 'BLACK');
  const sw = c.measureText(d.scoreText, x.ts(58), 'BLACK');
  x.text(d.overs, l + 52 + sw, top + 100, 28, t.textMuted, 120, 'BOLD');
  const cols = [l + 370, l + 710, l + 1050];
  for (const cx of cols) c.fillRect(cx - 20, top + 22, cx - 19, bottom - 62, Colors.withAlpha(t.accent, 0.5));
  if (s.showBatters) [d.striker, d.nonStriker].forEach((b, i) => {
    const cx = cols[i];
    const [n, sc] = x.batterText(b);
    x.text(n.toUpperCase(), cx, top + 38, 20, b?.onStrike === true ? t.accent : t.textMuted, 300, 'BOLD');
    x.text(sc, cx, top + 96, 40, t.text, 300, 'BLACK');
  });
  if (s.showBowler && d.bowler) {
    const bw = d.bowler;
    x.text(bw.name.toUpperCase(), cols[2], top + 38, 20, t.textMuted, 300, 'BOLD');
    x.text(`${bw.figures}  (${bw.overs})`, cols[2], top + 96, 40, t.text, 300, 'BLACK');
  }
  const rx = l + 1390;
  x.text(d.rrr != null ? 'RRR' : 'CRR', rx, top + 38, 20, t.textMuted, 140, 'BOLD');
  x.text(d.rrr ?? d.crr, rx, top + 96, 40, t.accent, 150, 'BLACK');
  c.fillRect(l + 24, bottom - 50, r - 24, bottom - 49, Colors.withAlpha(t.accent, 0.3));
  if (s.showThisOver) x.overDots(l + 36, bottom - 25, 14, 700, false, false);
  x.text(x.equationOrRates(), r - 36, bottom - 15, 24, t.accent, 760, 'BOLD', 'RIGHT');
  x.freeHitTag(l, top - 12);
}

/* 3. Professional Blue — two stacked tiers: players above, white score tab below. */
function twoTier(x: Ctx) {
  const { c, t, d, s, w, h } = x;
  const l = x.margin + 30;
  const r = w - x.margin - 30;
  const bottom = h - x.margin;
  const lowTop = bottom - 72;
  const upTop = lowTop - 62;
  const upR = l + 1380;
  c.fillGradientRect(l, upTop, upR, lowTop, t.panelAlt, t.panel);
  c.fillRect(l, upTop, upR, upTop + 3, t.accent);
  if (s.showBatters) [d.striker, d.nonStriker].forEach((b, i) => {
    const bx = l + 24 + i * 470;
    const [n, sc] = x.batterText(b);
    if (b?.onStrike === true) c.fillCircle(bx + 6, upTop + 32, 6, t.accent);
    x.text(removeSuffix(n, ' *'), bx + 22, upTop + 42, 28, t.text, 300, 'BOLD');
    x.text(sc, bx + 440, upTop + 42, 28, t.text, 120, 'BLACK', 'RIGHT');
  });
  if (s.showBowler && d.bowler) {
    const bw = d.bowler;
    x.text(bw.name, l + 980, upTop + 42, 28, t.textMuted, 230, 'BOLD');
    x.text(`${bw.figures} (${bw.overs})`, upR - 22, upTop + 42, 28, t.text, 160, 'BLACK', 'RIGHT');
  }
  c.fillRect(l, lowTop, r, bottom, t.panel);
  const team = x.teamColor(d.batting);
  c.fillRect(l, lowTop, l + 16, bottom, team);
  c.fillRect(l + 16, lowTop, l + 520, bottom, t.scoreBg);
  x.text(d.batting.name.toUpperCase(), l + 36, lowTop + 47, 28, t.scoreText, 220, 'BLACK');
  c.drawText(d.scoreText, l + 400, lowTop + 56, x.ts(52), t.scoreText, 'BLACK', 'RIGHT');
  x.text(d.overs, l + 500, lowTop + 50, 28, Colors.withAlpha(t.scoreText, 0.75), 90, 'BOLD', 'RIGHT');
  if (s.showThisOver) x.overDots(l + 550, lowTop + 36, 18, 520);
  x.text(x.equationOrRates(), r - 26, lowTop + 47, 28, t.text, r - l - 1130, 'BOLD', 'RIGHT');
  x.freeHitTag(upR + 20, lowTop - 8);
}

/* 4. Gold Championship — centre gold plate with black wings and gold rules. */
function centerPlate(x: Ctx) {
  const { c, t, d, s, w, h } = x;
  const cx = w / 2;
  const bottom = h - x.margin;
  const top = bottom - 120;
  const plateW = 440;
  const wingW = 620;
  const sl = t.slant;
  c.fillPolygon([cx - plateW / 2 - wingW, top + 18, cx - plateW / 2, top + 18, cx - plateW / 2, bottom, cx - plateW / 2 - wingW + sl, bottom], t.panel);
  c.fillPolygon([cx + plateW / 2, top + 18, cx + plateW / 2 + wingW, top + 18, cx + plateW / 2 + wingW - sl, bottom, cx + plateW / 2, bottom], t.panel);
  c.fillRect(cx - plateW / 2 - wingW, top + 18, cx + plateW / 2 + wingW, top + 20, t.accent);
  c.fillGradientPolygon([cx - plateW / 2 - sl, top, cx + plateW / 2 + sl, top, cx + plateW / 2, bottom, cx - plateW / 2, bottom],
    t.highlight, t.accent, cx - plateW / 2 - sl, top, cx + plateW / 2 + sl, bottom);
  x.text(`${d.batting.short}  v  ${d.bowling.short}`, cx, top + 32, 22, t.scoreText, plateW - 40, 'BLACK', 'CENTER');
  c.drawText(d.scoreText, cx, top + 88, x.ts(60), t.scoreText, 'BLACK', 'CENTER');
  x.text(`${d.overs} / ${d.maxOvers} OV`, cx, top + 114, 20, Colors.withAlpha(t.scoreText, 0.8), plateW - 40, 'BOLD', 'CENTER');
  const lw = cx - plateW / 2 - 30;
  if (s.showBatters) [d.striker, d.nonStriker].forEach((b, i) => {
    const y = top + 62 + i * 42;
    const [n, sc] = x.batterText(b);
    x.text(sc, lw, y, 30, t.highlight, 130, 'BLACK', 'RIGHT');
    x.text(n, lw - 150, y, 28, t.text, wingW - 220, b?.onStrike === true ? 'BLACK' : 'BOLD', 'RIGHT');
  });
  const rw = cx + plateW / 2 + 30;
  if (s.showBowler && d.bowler) {
    const bw = d.bowler;
    x.text(bw.name, rw, top + 62, 28, t.text, wingW - 230, 'BOLD');
    x.text(`${bw.figures} (${bw.overs})`, rw + wingW - 80, top + 62, 28, t.highlight, 170, 'BLACK', 'RIGHT');
  }
  if (s.showThisOver) x.overDots(rw, top + 94, 14, wingW - 90, true);
  const eq = x.equationOrRates().toUpperCase();
  const ew = Math.min(c.measureText(eq, x.ts(24), 'BLACK') + 70, 1160);
  c.fillPolygon([cx - ew / 2, top - 48, cx + ew / 2, top - 48, cx + ew / 2 - 16, top - 6, cx - ew / 2 + 16, top - 6], t.panel);
  c.fillRect(cx - ew / 2 + 16, top - 8, cx + ew / 2 - 16, top - 6, t.accent);
  x.text(eq, cx, top - 18, 24, t.highlight, ew - 50, 'BLACK', 'CENTER');
  x.freeHitTag(cx - plateW / 2 - wingW, top - 10);
}

/* 5. Red Sports — separate slanted segments with gaps. */
function segmented(x: Ctx) {
  const { c, t, d, s, w, h } = x;
  const bottom = h - x.margin;
  const top = bottom - 92;
  let l = x.margin + 20;
  const sl = t.slant;
  const gap = 10;
  const seg = (width: number, color: number) => { x.slantRect(l, top, l + width, bottom, sl, color); const start = l; l += width + gap - sl * 0.2; return start; };
  const team = x.teamColor(d.batting);
  const a = seg(170, team);
  c.drawText(d.batting.short, a + 90, top + 62, x.ts(40), Colors.onColor(team), 'BLACK', 'CENTER');
  const b = seg(330, t.scoreBg);
  c.drawText(d.scoreText, b + 50, top + 66, x.ts(56), t.scoreText, 'BLACK');
  x.text(d.overs, b + 300, top + 62, 30, t.scoreText, 100, 'BOLD', 'RIGHT');
  const bb = seg(640, t.panel);
  if (s.showBatters) [d.striker, d.nonStriker].forEach((bt, i) => {
    const bx = bb + 50 + i * 300;
    const [n, sc] = x.batterText(bt);
    x.text(n.toUpperCase(), bx, top + 38, 22, bt?.onStrike === true ? t.accent : t.textMuted, 270, 'BLACK');
    x.text(sc, bx, top + 76, 30, t.text, 270, 'BLACK');
  });
  const bo = seg(390, t.panel);
  if (s.showBowler && d.bowler) {
    const bw = d.bowler;
    x.text(bw.name.toUpperCase(), bo + 46, top + 38, 22, t.textMuted, 320, 'BLACK');
    x.text(`${bw.figures} (${bw.overs})`, bo + 46, top + 76, 30, t.text, 320, 'BLACK');
  }
  const rest = w - x.margin - 20 - l;
  const ov = seg(rest, t.panel);
  if (s.showThisOver) x.overDots(ov + 40, top + 32, 15, rest - 70, false, false);
  x.text(x.equationOrRates(), ov + 40, top + 80, 22, t.text, rest - 70, 'BOLD');
  x.freeHitTag(x.margin + 20, top - 10);
}

/* 6. Minimal Scorebar — compact top-left bug for a clean picture. */
function cornerBug(x: Ctx) {
  const { c, t, d, s } = x;
  const l = x.margin;
  const top = x.margin;
  const width = 560;
  const rad = t.radius;
  const rows = 1 + (s.showBatters ? 2 : 0) + (s.showBowler || s.showThisOver ? 1 : 0);
  const height = 70 + (rows - 1) * 40 + 12;
  c.fillRoundRect(l, top, l + width, top + height, rad, t.panel);
  const team = x.teamColor(d.batting);
  c.fillRoundRect(l + 10, top + 10, l + 120, top + 60, rad * 0.6, team);
  c.drawText(d.batting.short, l + 65, top + 46, x.ts(28), Colors.onColor(team), 'BLACK', 'CENTER');
  c.drawText(d.scoreText, l + 136, top + 50, x.ts(40), t.text, 'BLACK');
  const sw = c.measureText(d.scoreText, x.ts(40), 'BLACK');
  x.text(`${d.overs} ov`, l + 150 + sw, top + 48, 24, t.textMuted, 120, 'BOLD');
  x.text(d.rrr != null ? `RRR ${d.rrr}` : `CRR ${d.crr}`, l + width - 16, top + 48, 22, t.highlight, 140, 'BOLD', 'RIGHT');
  let y = top + 104;
  if (s.showBatters) for (const b of [d.striker, d.nonStriker]) {
    const [n, sc] = x.batterText(b);
    x.text(n, l + 20, y, 24, b?.onStrike === true ? t.text : t.textMuted, 380, 'BOLD');
    x.text(sc, l + width - 20, y, 24, t.text, 120, 'BLACK', 'RIGHT');
    y += 40;
  }
  if (s.showBowler || s.showThisOver) {
    if (s.showBowler && d.bowler) x.text(`${Text.shortName(d.bowler.name)} ${d.bowler.figures}`, l + 20, y, 22, t.textMuted, 200, 'BOLD');
    if (s.showThisOver) x.overDots(l + 230, y - 8, 13, width - 250);
  }
  if (s.showEquation && d.equation != null) {
    const ew = c.measureText(d.equation, x.ts(22), 'BOLD') + 32;
    c.fillRoundRect(l, top + height + 8, l + ew, top + height + 48, rad, t.panelAlt);
    x.text(d.equation, l + 16, top + height + 36, 22, t.text, ew, 'BOLD');
  }
  if (d.freeHit) x.freeHitTag(l, top + height + 110);
}

/* 7. Night Cricket — deep purple bar with neon glow lines and outlined ball rings. */
function neon(x: Ctx) {
  const { c, t, d, s, w, h } = x;
  const l = x.margin + 20;
  const r = w - x.margin - 20;
  const bottom = h - x.margin;
  const top = bottom - 104;
  c.fillGradientRect(l, top, r, bottom, t.panelAlt, t.panel);
  for (let i = 0; i < 6; i++) c.fillRect(l, top - i * 2, r, top - i * 2 + 2, Colors.withAlpha(t.accent, 0.8 / (i + 1)));
  for (let i = 0; i < 4; i++) c.fillRect(l, bottom - 2 + i * 2, r, bottom + i * 2, Colors.withAlpha(t.highlight, 0.6 / (i + 1)));
  x.text(d.batting.short, l + 28, top + 40, 24, t.highlight, 120, 'BLACK');
  x.text(d.overs + ' OV', l + 28, top + 80, 24, t.textMuted, 120, 'BOLD');
  for (let i = 0; i < 3; i++) c.drawText(d.scoreText, l + 150, top + 78, x.ts(64), Colors.withAlpha(t.accent, 0.18 * (3 - i)), 'BLACK');
  c.drawText(d.scoreText, l + 150, top + 78, x.ts(64), t.accent, 'BLACK');
  const bx = l + 470;
  c.fillRect(bx - 24, top + 20, bx - 22, bottom - 20, Colors.withAlpha(t.highlight, 0.7));
  if (s.showBatters) [d.striker, d.nonStriker].forEach((b, i) => {
    const y = top + 44 + i * 40;
    const [n, sc] = x.batterText(b);
    x.text(n, bx, y, 28, b?.onStrike === true ? t.text : t.textMuted, 320, 'BOLD');
    x.text(sc, bx + 450, y, 28, t.accent, 120, 'BLACK', 'RIGHT');
  });
  const ox = bx + 490;
  c.fillRect(ox - 24, top + 20, ox - 22, bottom - 20, Colors.withAlpha(t.highlight, 0.7));
  if (s.showBowler && d.bowler) {
    const bw = d.bowler;
    x.text(bw.name, ox, top + 44, 28, t.text, 280, 'BOLD');
    x.text(`${bw.figures} (${bw.overs})`, ox + 440, top + 44, 28, t.highlight, 150, 'BLACK', 'RIGHT');
  }
  if (s.showThisOver) x.overDots(ox, top + 76, 16, 450, true);
  x.text(x.equationOrRates(), r - 28, top + 64, 28, t.text, r - ox - 500, 'BOLD', 'RIGHT');
  x.freeHitTag(l, top - 20);
}

/* 8. Local Tournament — tournament strip on top, both team badges, chunky readable blocks. */
function tournament(x: Ctx) {
  const { c, t, d, s, w, h } = x;
  const l = x.margin + 20;
  const r = w - x.margin - 20;
  const bottom = h - x.margin;
  const top = bottom - 112;
  const rad = t.radius;
  const stripTitle = [d.tournament.trim() ? d.tournament : d.title, d.venue].filter((v) => v.trim()).join('  •  ').toUpperCase();
  const sw = Math.max(360, Math.min(r - l, c.measureText(stripTitle, x.ts(22), 'BLACK') + 60));
  c.fillRoundRect(l, top - 40, l + sw, top + rad, rad, t.accent);
  x.text(stripTitle, l + 30, top - 11, 22, Colors.onColor(t.accent), sw - 50, 'BLACK');
  c.fillRoundRect(l, top, r, bottom, rad, t.panel);
  x.logo(d.batting, l + 52, top + 56, 36);
  x.logo(d.bowling, l + 128, top + 56, 26);
  c.fillRoundRect(l + 172, top + 14, l + 470, bottom - 14, rad * 0.7, t.scoreBg);
  c.drawText(d.scoreText, l + 290, top + 76, x.ts(56), t.scoreText, 'BLACK', 'CENTER');
  x.text(`${d.overs}`, l + 450, top + 72, 30, t.scoreText, 80, 'BLACK', 'RIGHT');
  const bx = l + 500;
  if (s.showBatters) [d.striker, d.nonStriker].forEach((b, i) => {
    const y = top + 48 + i * 42;
    const [n, sc] = x.batterText(b);
    x.text(n, bx, y, 28, t.text, 330, b?.onStrike === true ? 'BLACK' : 'BOLD');
    x.text(sc, bx + 470, y, 30, t.highlight, 130, 'BLACK', 'RIGHT');
  });
  const ox = bx + 510;
  c.fillRoundRect(ox - 16, top + 12, r - 12, bottom - 12, rad * 0.7, t.panelAlt);
  if (s.showBowler && d.bowler) {
    const bw = d.bowler;
    x.text(bw.name, ox + 8, top + 46, 26, t.text, 280, 'BOLD');
    x.text(`${bw.figures} (${bw.overs})`, ox + 470, top + 46, 26, t.highlight, 160, 'BLACK', 'RIGHT');
  }
  if (s.showThisOver) x.overDots(ox + 8, top + 80, 16, 470);
  x.text(x.equationOrRates(), r - 32, top + 66, 26, t.textMuted, r - ox - 540, 'BOLD', 'RIGHT');
  x.freeHitTag(r - 220, top - 8);
}

/* Portrait output (1080 wide): a stacked panel that keeps every theme's colours and shapes. */
function portrait(x: Ctx) {
  const { c, t, d, s, w, h } = x;
  const l = x.margin;
  const r = w - x.margin;
  const bottom = h - x.margin - 40;
  const rowH = 64;
  const rows = 1 + (s.showBatters ? 1 : 0) + (s.showBowler || s.showThisOver ? 1 : 0) + (s.showEquation && d.equation != null ? 1 : 0);
  const top = bottom - rowH * rows - 70;
  const rad = Math.min(t.radius, 16);
  c.fillRoundRect(l, top, r, bottom, rad, t.panel);
  const team = x.teamColor(d.batting);
  if (t.slant > 0) x.slantRect(l, top, l + 190, top + 104, t.slant, team, false);
  else c.fillRoundRect(l, top, l + 190, top + 104, rad, team);
  c.drawText(d.batting.short, l + 90, top + 68, x.ts(42), Colors.onColor(team), 'BLACK', 'CENTER');
  c.drawText(d.scoreText, l + 220, top + 76, x.ts(64), t.text, 'BLACK');
  x.text(`${d.overs} / ${d.maxOvers}`, r - 24, top + 70, 32, t.textMuted, 220, 'BOLD', 'RIGHT');
  c.fillRect(l, top + 104, r, top + 108, t.accent);
  let y = top + 104 + rowH - 14;
  const half = (r - l) / 2;
  if (s.showBatters) {
    [d.striker, d.nonStriker].forEach((b, i) => {
      const bx = l + 24 + i * half;
      const [, sc] = x.batterText(b);
      const nameW = half - 150;
      const raw = b?.name ?? '—';
      const n = (c.measureText(raw, x.ts(28)) > nameW * 1.2 ? Text.shortName(raw) : raw) + (b?.onStrike === true ? ' *' : '');
      x.text(n, bx, y, 28, b?.onStrike === true ? t.text : t.textMuted, nameW, 'BOLD');
      x.text(sc, bx + half - 40, y, 28, t.text, 120, 'BLACK', 'RIGHT');
    });
    y += rowH;
  }
  if (s.showBowler || s.showThisOver) {
    if (s.showBowler && d.bowler) x.text(`${Text.shortName(d.bowler.name)} ${d.bowler.figures}`, l + 24, y, 26, t.textMuted, 300, 'BOLD');
    if (s.showThisOver) x.overDots(l + 360, y - 9, 17, r - l - 380);
    y += rowH;
  }
  if (s.showEquation && d.equation != null) x.text(d.equation, l + 24, y, 26, t.highlight === t.panel ? t.text : t.highlight, r - l - 48, 'BOLD');
  x.freeHitTag(l, top - 10);
}
