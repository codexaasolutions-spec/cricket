// Port of overlay/Animations.kt — FOUR/SIX/WICKET bands, extra pills, spark bursts and stumps.
import type { HighlightType } from '../scoring/state';
import { JavaRandom } from '../javaRandom';
import { Colors, Ease, Text } from './canvas';
import type { AnimationSettings, Motion } from './settings';
import type { Theme } from './theme';
import type { Ctx } from './scorebars';
import { leagueEvent } from './league';

/** One queued event graphic. */
export class EventAnimation {
  startedAt = -1;
  queuedAt = 0;
  constructor(readonly type: HighlightType, readonly headline: string, readonly detail: string, readonly settings: AnimationSettings, readonly seed: number) {}
  progress(now: number): number { return this.startedAt < 0 ? 0 : (now - this.startedAt) / this.settings.durationMs; }
}

const HEADLINES: Record<HighlightType, string> = {
  FIVE_WICKETS: 'FIVE WICKETS',
  FOUR: 'FOUR', SIX: 'SIX', WICKET: 'WICKET', NO_BALL: 'NO BALL', WIDE: 'WIDE', FREE_HIT: 'FREE HIT', FIFTY: 'FIFTY',
  HUNDRED: 'CENTURY', HAT_TRICK: 'HAT-TRICK', END_OF_OVER: 'END OF OVER', INNINGS_BREAK: 'INNINGS BREAK', MATCH_WON: 'MATCH WON',
};

function color(t: Theme, type: HighlightType): number {
  switch (type) {
    case 'FOUR': return t.four;
    case 'SIX': case 'HUNDRED': case 'MATCH_WON': return t.six;
    case 'WICKET': case 'HAT_TRICK': return t.wicket;
    case 'NO_BALL': case 'WIDE': case 'FREE_HIT': return t.extra;
    case 'FIFTY': case 'FIVE_WICKETS': return Colors.luminance(t.highlight) > 0.9 ? t.accent : t.highlight;
    case 'END_OF_OVER': case 'INNINGS_BREAK': return t.accent;
  }
}

const small = (type: HighlightType) => type === 'NO_BALL' || type === 'WIDE' || type === 'FREE_HIT';

export const Animations = {
  headline: (type: HighlightType) => HEADLINES[type],

  draw(x: Ctx, a: EventAnimation, now: number) {
    const p = Ease.clamp01(a.progress(now));
    const dur = a.settings.durationMs;
    const inEnd = Math.max(0.08, Math.min(0.3, 450 / dur));
    const outStart = 1 - Math.max(0.08, Math.min(0.25, 380 / dur));
    const enter = Ease.outCubic(Ease.seg(p, 0, inEnd));
    const exit = Ease.inCubic(Ease.seg(p, outStart, 1));
    const col = color(x.t, a.type);
    const c = x.c;
    const scale = x.s.animationScale;
    c.save();
    if (scale !== 1) c.scale(scale, scale, x.w / 2, x.h * 0.47);
    applyMotion(x, a.settings.enter, enter, true);
    applyMotion(x, a.settings.exit, exit, false);
    if (x.t.id === 'broadcast_navy') broadcastEvent(x, a, col, p);
    else if (small(a.type)) pill(x, a, col, p); else band(x, a, col, p);
    c.restore();
  },
};

/** Restrained broadcast treatment: stable typography, solid plates, no particles or pulsing. */
function broadcastEvent(x: Ctx, a: EventAnimation, col: number, p: number) {
  if (['FOUR', 'SIX', 'WICKET', 'FIFTY', 'HUNDRED', 'FIVE_WICKETS'].includes(a.type)) { leagueEvent(x, a, p); return; }
  const { c, t, w, h } = x;
  const width = Math.min(w - x.margin * 2, w > h ? 1220 : 940);
  const left = (w - width) / 2, cy = h * .47;
  const compact = small(a.type), height = compact ? 160 : 240;
  const top = cy - height / 2;
  c.fillRect(left, top, left + width, top + height, t.panel);
  c.fillRect(left, top, left + 10, top + height, col);
  c.fillRect(left, top + height - 4, left + width, top + height, col);
  Text.fit(c, a.headline, left + 46, top + (compact ? 93 : 143), x.ts(compact ? 72 : 112), t.text, width - 92, 'BLACK');
  Text.fit(c, a.detail.trim() || x.d.batting.name.toUpperCase(), left + 46, top + height - 28, x.ts(26), t.textMuted, width - 92, 'BOLD');
}

/** Applies the entrance (k 0 → hidden, 1 → shown) or exit (k 0 → shown, 1 → gone) transform. */
function applyMotion(x: Ctx, m: Motion, k: number, entering: boolean) {
  const c = x.c;
  const shown = entering ? k : 1 - k;
  if (shown >= 0.999) return;
  switch (m) {
    case 'SLIDE': c.translate(entering ? -(1 - k) * x.w : k * x.w, 0); break;
    case 'WIPE': { const half = (x.w / 2) * shown; c.clipRect(x.w / 2 - half, 0, x.w / 2 + half, x.h); break; }
    case 'ZOOM': {
      // Text is never scaled: a changing scale re-rasterises every glyph each frame and the type shimmers.
      // The "zoom" feel is a short whole-pixel rise plus fade instead.
      const rise = entering ? Math.round((1 - Ease.outCubic(k)) * 28) : 0;
      if (rise) c.translate(0, rise);
      c.multiplyAlpha(Ease.clamp01(shown * 1.6));
      break;
    }
    case 'FADE': c.multiplyAlpha(shown); break;
  }
}

function band(x: Ctx, a: EventAnimation, col: number, p: number) {
  const { c, t, w, h } = x;
  const big = a.type === 'MATCH_WON' || a.type === 'INNINGS_BREAK' || a.type === 'END_OF_OVER';
  const cy = w > h ? h * 0.52 : h * 0.45;
  const bh = big ? 220 : 250;
  const top = cy - bh / 2;
  const bottom = cy + bh / 2;
  const onCol = Colors.onColor(col);
  c.fillRect(0, top - 14, w, bottom + 14, Colors.withAlpha(Colors.BLACK, 0.35));
  c.fillGradientRect(0, top, w, bottom, Colors.lighten(col, 0.12), Colors.darken(col, 0.18));
  c.save();
  c.clipRect(0, top, w, bottom);
  // Static texture: stripes that scroll across the full width read as the whole screen vibrating.
  let sx = -bh - 160;
  while (sx < w + bh) {
    c.fillPolygon([sx, bottom, sx + 60, bottom, sx + 60 + bh, top, sx + bh, top], Colors.withAlpha(onCol, 0.06));
    sx += 160;
  }
  c.restore();
  c.fillRect(0, top, w, top + 6, Colors.withAlpha(onCol, 0.5));
  c.fillRect(0, bottom - 6, w, bottom, Colors.withAlpha(onCol, 0.5));
  if (a.type === 'SIX') bursts(x, a.seed, w / 2, cy, bh, p, onCol);
  else if (a.type === 'WICKET' || a.type === 'HAT_TRICK') stumps(x, w / 2 - c.measureText(a.headline, x.ts(170), 'BLACK') / 2 - 130, cy + 14, bh * 0.5, onCol, p);
  const pulse = 1;
  const headSize = a.headline.length > 10 ? 120 : big ? 130 : 170;
  c.save();
  c.scale(pulse, pulse, w / 2, cy);
  Text.fit(c, a.headline, w / 2 + 6, cy + headSize * 0.32 + 6, x.ts(headSize), Colors.withAlpha(Colors.BLACK, 0.3), w * 0.86, 'BLACK', 'CENTER');
  Text.fit(c, a.headline, w / 2, cy + headSize * 0.32, x.ts(headSize), onCol, w * 0.86, 'BLACK', 'CENTER');
  c.restore();
  if (a.detail.trim()) {
    const dw = Math.min(c.measureText(a.detail, x.ts(38), 'BOLD') + 80, w * 0.9);
    c.fillRoundRect(w / 2 - dw / 2, bottom + 22, w / 2 + dw / 2, bottom + 92, Math.min(t.radius, 12), t.panel);
    c.fillRect(w / 2 - dw / 2, bottom + 22, w / 2 + dw / 2, bottom + 27, col);
    Text.fit(c, a.detail, w / 2, bottom + 72, x.ts(38), t.text, dw - 40, 'BOLD', 'CENTER');
  }
}

function pill(x: Ctx, a: EventAnimation, col: number, _p: number) {
  const { c, w, h } = x;
  const label = a.headline;
  const size = 72;
  const tw = c.measureText(label, x.ts(size), 'BLACK');
  const pw = tw + 120;
  const cy = w > h ? h * 0.62 : h * 0.55;
  const l = w / 2 - pw / 2;
  c.fillRoundRect(l + 6, cy - 62 + 8, l + pw + 6, cy + 62 + 8, 62, Colors.withAlpha(Colors.BLACK, 0.3));
  c.fillRoundRect(l, cy - 62, l + pw, cy + 62, 62, col);
  const glow = 0.25;
  c.fillRoundRect(l + 8, cy - 54, l + pw - 8, cy - 20, 30, Colors.withAlpha(Colors.WHITE, glow * 0.4));
  c.drawText(label, w / 2, cy + size * 0.34, x.ts(size), Colors.onColor(col), 'BLACK', 'CENTER');
  if (a.detail.trim()) Text.fit(c, a.detail, w / 2, cy + 112, x.ts(32), Colors.WHITE, w * 0.8, 'BOLD', 'CENTER');
}

/** Deterministic spark burst for SIX (java.util.Random-compatible sequence). */
function bursts(x: Ctx, seed: number, cx: number, cy: number, bh: number, p: number, col: number) {
  const rnd = new JavaRandom(seed);
  const k = Ease.outCubic(Ease.seg(p, 0.05, 0.6));
  for (let i = 0; i < 26; i++) {
    const ang = rnd.nextFloat() * Math.PI * 2;
    const dist = (0.6 + rnd.nextFloat() * 1.2) * bh * 2.2 * k;
    const px = cx + Math.cos(ang) * dist * 1.8;
    const py = cy + Math.sin(ang) * dist * 0.45;
    const r = (4 + rnd.nextFloat() * 8) * (1 - k * 0.6);
    x.c.fillCircle(px, py, r, Colors.withAlpha(col, 0.75 * (1 - k * 0.7)));
  }
}

/** Three stumps with flying bails. */
function stumps(x: Ctx, cx: number, cy: number, height: number, col: number, p: number) {
  const c = x.c;
  const sw = height * 0.09;
  const gap = height * 0.22;
  const top = cy - height / 2;
  const k = Ease.outCubic(Ease.seg(p, 0.08, 0.45));
  for (let i = -1; i <= 1; i++) {
    const lean = i === 0 ? k * 0.25 * height : 0;
    const sx = cx + i * gap;
    c.fillPolygon([sx - sw / 2 + lean, top, sx + sw / 2 + lean, top, sx + sw / 2, top + height, sx - sw / 2, top + height], col);
  }
  const lift = k * height * 0.22;
  c.save(); c.translate(-k * gap * 0.6, 0);
  c.fillRoundRect(cx - gap - sw * 0.6, top - 10 - lift - sw * 0.35, cx - sw * 0.2, top - 10 - lift + sw * 0.35, sw / 3, col);
  c.restore();
  c.save(); c.translate(k * gap * 0.7, 0);
  c.fillRoundRect(cx + sw * 0.2, top - 10 - lift * 0.7 - sw * 0.35, cx + gap + sw * 0.6, top - 10 - lift * 0.7 + sw * 0.35, sw / 3, col);
  c.restore();
}
