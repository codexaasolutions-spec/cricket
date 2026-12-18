// Port of overlay/Canvas.kt. Colours are ARGB numbers held as unsigned 32-bit values (0xAARRGGBB).

export type FontWeight = 'REGULAR' | 'BOLD' | 'BLACK';
export type Align = 'LEFT' | 'CENTER' | 'RIGHT';

/** Minimal 2D drawing surface used by every broadcast graphic. */
export interface OverlayCanvas {
  save(): void;
  restore(): void;
  translate(dx: number, dy: number): void;
  scale(sx: number, sy: number, px?: number, py?: number): void;
  clipRect(l: number, t: number, r: number, b: number): void;
  /** Multiplies the current global alpha (restored by restore()). */
  multiplyAlpha(a: number): void;
  fillRect(l: number, t: number, r: number, b: number, color: number): void;
  fillRoundRect(l: number, t: number, r: number, b: number, radius: number, color: number): void;
  fillGradientRect(l: number, t: number, r: number, b: number, from: number, to: number, vertical?: boolean): void;
  /** Closed polygon from x0,y0,x1,y1,... */
  fillPolygon(points: number[], color: number): void;
  fillGradientPolygon(points: number[], from: number, to: number, l: number, t: number, r: number, b: number, vertical?: boolean): void;
  fillCircle(cx: number, cy: number, radius: number, color: number): void;
  strokeRect(l: number, t: number, r: number, b: number, width: number, color: number): void;
  strokeLine(x0: number, y0: number, x1: number, y1: number, width: number, color: number): void;
  /** Draws text with its baseline at y. */
  drawText(text: string, x: number, y: number, size: number, color: number, weight?: FontWeight, align?: Align): void;
  measureText(text: string, size: number, weight?: FontWeight): number;
  /** Draws a registered image (team logo, player photo). Returns false if it is not available. */
  drawImage(key: string, l: number, t: number, r: number, b: number): boolean;
}

export const Text = {
  /**
   * Draws text so it fits in maxWidth: first condenses horizontally down to 78 %, then shrinks the
   * size down to 70 %, then truncates with an ellipsis.
   */
  fit(c: OverlayCanvas, text: string, x: number, y: number, size: number, color: number, maxWidth: number, weight: FontWeight = 'BOLD', align: Align = 'LEFT'): void {
    if (text.length === 0 || maxWidth <= 0) return;
    let s = size;
    let w = c.measureText(text, s, weight);
    if (w <= maxWidth) { c.drawText(text, x, y, s, color, weight, align); return; }
    const squeeze = maxWidth / w;
    if (squeeze >= 0.78) { drawSqueezed(c, text, x, y, s, color, weight, align, squeeze); return; }
    while (s > size * 0.7) {
      s -= size * 0.05;
      w = c.measureText(text, s, weight);
      if (w * 0.78 <= maxWidth) { drawSqueezed(c, text, x, y, s, color, weight, align, Math.min(1, maxWidth / w)); return; }
    }
    let t = text;
    while (t.length > 1 && c.measureText(`${t}…`, s, weight) * 0.78 > maxWidth) t = t.slice(0, -1);
    const final = `${t.trimEnd()}…`;
    drawSqueezed(c, final, x, y, s, color, weight, align, Math.min(1, maxWidth / c.measureText(final, s, weight)));
  },
  /** "Muhammad Rizwan" → "M. Rizwan"; single names unchanged. */
  shortName(full: string): string {
    const parts = full.trim().split(/\s+/);
    if (parts.length < 2) return full.trim();
    return parts.slice(0, -1).map((p) => `${p[0].toUpperCase()}.`).join(' ') + ' ' + parts[parts.length - 1];
  },
};

function drawSqueezed(c: OverlayCanvas, text: string, x: number, y: number, size: number, color: number, weight: FontWeight, align: Align, sx: number) {
  if (sx >= 0.999) { c.drawText(text, x, y, size, color, weight, align); return; }
  c.save();
  c.scale(sx, 1, x, y);
  c.drawText(text, x, y, size, color, weight, align);
  c.restore();
}

const u32 = (v: number) => v >>> 0;
const ch = (c: number, s: number) => (c >>> s) & 0xff;
const clampByte = (v: number) => Math.max(0, Math.min(255, Math.trunc(v)));

export const Colors = {
  WHITE: 0xffffffff,
  BLACK: 0xff000000,
  TRANSPARENT: 0,
  argb: (a: number, r: number, g: number, b: number) => u32((a << 24) | (r << 16) | (g << 8) | b),
  alpha: (c: number) => c >>> 24,
  withAlpha: (c: number, a: number) => u32((clampByte((c >>> 24) * a) << 24) | (c & 0xffffff)),
  mix(a: number, b: number, t: number): number {
    const lerp = (x: number, y: number) => clampByte(x + (y - x) * t);
    return Colors.argb(lerp(ch(a, 24), ch(b, 24)), lerp(ch(a, 16), ch(b, 16)), lerp(ch(a, 8), ch(b, 8)), lerp(ch(a, 0), ch(b, 0)));
  },
  lighten: (c: number, t: number) => Colors.mix(c, u32(0xffffff | (c & 0xff000000)), t),
  darken: (c: number, t: number) => Colors.mix(c, u32(c & 0xff000000), t),
  luminance(c: number): number {
    return 0.2126 * (ch(c, 16) / 255) + 0.7152 * (ch(c, 8) / 255) + 0.0722 * (ch(c, 0) / 255);
  },
  /** Black or white, whichever reads better on bg. */
  onColor: (bg: number) => (Colors.luminance(bg) > 0.55 ? 0xff111111 : 0xffffffff),
  /** CSS rgba() string for a canvas fillStyle. */
  css(c: number): string {
    return `rgba(${ch(c, 16)},${ch(c, 8)},${ch(c, 0)},${(ch(c, 24) / 255).toFixed(4)})`;
  },
  /** "#RRGGBB" (alpha dropped), used by colour inputs. */
  hex(c: number): string {
    return '#' + (c & 0xffffff).toString(16).padStart(6, '0').toUpperCase();
  },
  fromHex(hex: string): number {
    const v = parseInt(hex.replace('#', ''), 16);
    return u32(0xff000000 | (v & 0xffffff));
  },
};

export const Ease = {
  outCubic: (t: number) => 1 - (1 - t) ** 3,
  inCubic: (t: number) => t * t * t,
  outQuart: (t: number) => 1 - (1 - t) ** 4,
  outBack(t: number): number { const c1 = 1.70158; const c3 = c1 + 1; const x = t - 1; return 1 + c3 * x * x * x + c1 * x * x; },
  clamp01: (t: number) => Math.max(0, Math.min(1, t)),
  /** Progress of t inside a..b, clamped. */
  seg: (t: number, a: number, b: number) => Ease.clamp01((t - a) / (b - a)),
};
