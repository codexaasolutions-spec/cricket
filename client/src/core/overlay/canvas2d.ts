// Browser implementation of OverlayCanvas on top of the Canvas 2D API (works on HTMLCanvasElement and OffscreenCanvas).
import { Colors, type Align, type FontWeight, type OverlayCanvas } from './canvas';

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export const OVERLAY_FONT = "'Inter', 'Segoe UI', Roboto, 'Noto Sans', 'Helvetica Neue', Arial, sans-serif";
const WEIGHTS: Record<FontWeight, number> = { REGULAR: 400, BOLD: 700, BLACK: 900 };
const ALIGNS: Record<Align, CanvasTextAlign> = { LEFT: 'left', CENTER: 'center', RIGHT: 'right' };

/** Registry of images (team logos, player photos) the overlay may draw by key. */
export class ImageRegistry {
  version = 0;
  private images = new Map<string, CanvasImageSource>();
  set(key: string, img: CanvasImageSource | null) { if (img) this.images.set(key, img); else this.images.delete(key); this.version++; }
  get(key: string) { return this.images.get(key); }
  clear() { this.images.clear(); this.version++; }
}

export class Canvas2DOverlay implements OverlayCanvas {
  private depth = 0;
  private measureCache = new Map<string, number>();
  constructor(private readonly g: Ctx2D, private readonly images: ImageRegistry = new ImageRegistry(), private readonly fontFamily = OVERLAY_FONT) {}

  save() { this.g.save(); this.depth++; }
  restore() { if (this.depth > 0) { this.g.restore(); this.depth--; } }
  /** Recover every nested transform/clip, even if a graphic throws midway through a frame. */
  frame(draw: () => void) {
    const depth = this.depth;
    this.save();
    try { draw(); } finally { while (this.depth > depth) this.restore(); }
  }
  /**
   * Moves the origin, snapped to whole device pixels when the current transform is axis-aligned. A graphic sliding
   * by fractional pixels is re-rasterised with different anti-aliasing every frame, which makes text and thin rules
   * shimmer ("shake") while they move; whole-pixel steps keep every glyph identical from frame to frame.
   */
  translate(dx: number, dy: number) {
    const g = this.g;
    if (typeof g.getTransform === 'function') {
      const m = g.getTransform();
      if (m.b === 0 && m.c === 0 && m.a > 0 && m.d > 0) {
        dx = (Math.round(m.e + dx * m.a) - m.e) / m.a;
        dy = (Math.round(m.f + dy * m.d) - m.f) / m.d;
      }
    }
    g.translate(dx, dy);
  }
  scale(sx: number, sy: number, px = 0, py = 0) {
    if (px !== 0 || py !== 0) { this.g.translate(px, py); this.g.scale(sx, sy); this.g.translate(-px, -py); }
    else this.g.scale(sx, sy);
  }
  clipRect(l: number, t: number, r: number, b: number) {
    this.g.beginPath(); this.g.rect(l, t, r - l, b - t); this.g.clip();
  }
  multiplyAlpha(a: number) { this.g.globalAlpha *= Math.max(0, Math.min(1, a)); }

  fillRect(l: number, t: number, r: number, b: number, color: number) {
    this.g.fillStyle = Colors.css(color);
    this.g.fillRect(l, t, r - l, b - t);
  }
  fillRoundRect(l: number, t: number, r: number, b: number, radius: number, color: number) {
    const g = this.g;
    g.fillStyle = Colors.css(color);
    const rad = Math.max(0, Math.min(radius, (r - l) / 2, (b - t) / 2));
    g.beginPath();
    if (rad <= 0) g.rect(l, t, r - l, b - t);
    else if (typeof g.roundRect === 'function') g.roundRect(l, t, r - l, b - t, rad);
    else {
      g.moveTo(l + rad, t); g.arcTo(r, t, r, b, rad); g.arcTo(r, b, l, b, rad); g.arcTo(l, b, l, t, rad); g.arcTo(l, t, r, t, rad); g.closePath();
    }
    g.fill();
  }
  fillGradientRect(l: number, t: number, r: number, b: number, from: number, to: number, vertical = true) {
    const g = this.g;
    const grad = vertical ? g.createLinearGradient(l, t, l, b) : g.createLinearGradient(l, t, r, t);
    grad.addColorStop(0, Colors.css(from)); grad.addColorStop(1, Colors.css(to));
    g.fillStyle = grad;
    g.fillRect(l, t, r - l, b - t);
  }
  private path(points: number[]) {
    const g = this.g;
    g.beginPath();
    g.moveTo(points[0], points[1]);
    for (let i = 2; i + 1 < points.length; i += 2) g.lineTo(points[i], points[i + 1]);
    g.closePath();
  }
  fillPolygon(points: number[], color: number) {
    if (points.length < 6) return;
    this.path(points);
    this.g.fillStyle = Colors.css(color);
    this.g.fill();
  }
  fillGradientPolygon(points: number[], from: number, to: number, l: number, t: number, r: number, b: number, vertical = true) {
    if (points.length < 6) return;
    const g = this.g;
    const grad = vertical ? g.createLinearGradient(l, t, l, b) : g.createLinearGradient(l, t, r, t);
    grad.addColorStop(0, Colors.css(from)); grad.addColorStop(1, Colors.css(to));
    this.path(points);
    g.fillStyle = grad;
    g.fill();
  }
  fillCircle(cx: number, cy: number, radius: number, color: number) {
    if (radius <= 0) return;
    const g = this.g;
    g.beginPath(); g.arc(cx, cy, radius, 0, Math.PI * 2);
    g.fillStyle = Colors.css(color); g.fill();
  }
  strokeRect(l: number, t: number, r: number, b: number, width: number, color: number) {
    this.g.lineWidth = width; this.g.strokeStyle = Colors.css(color);
    this.g.strokeRect(l, t, r - l, b - t);
  }
  strokeLine(x0: number, y0: number, x1: number, y1: number, width: number, color: number) {
    const g = this.g;
    g.lineWidth = width; g.strokeStyle = Colors.css(color);
    g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
  }
  private font(size: number, weight: FontWeight) { return `${WEIGHTS[weight]} ${Math.max(1, size).toFixed(2)}px ${this.fontFamily}`; }
  drawText(text: string, x: number, y: number, size: number, color: number, weight: FontWeight = 'BOLD', align: Align = 'LEFT') {
    const g = this.g;
    g.font = this.font(size, weight);
    g.textAlign = ALIGNS[align];
    g.textBaseline = 'alphabetic';
    g.fillStyle = Colors.css(color);
    g.fillText(text, x, y);
  }
  measureText(text: string, size: number, weight: FontWeight = 'BOLD'): number {
    const font = this.font(size, weight);
    const key = font + '\u0000' + text;
    const hit = this.measureCache.get(key);
    if (hit !== undefined) return hit;
    this.g.font = font;
    const w = this.g.measureText(text).width;
    if (this.measureCache.size > 4000) this.measureCache.clear();
    this.measureCache.set(key, w);
    return w;
  }
  drawImage(key: string, l: number, t: number, r: number, b: number): boolean {
    const img = this.images.get(key);
    if (!img) return false;
    const g = this.g;
    this.save();
    try {
      g.beginPath();
      g.arc((l + r) / 2, (t + b) / 2, Math.min(r - l, b - t) / 2, 0, Math.PI * 2);
      g.clip();
      g.drawImage(img, l, t, r - l, b - t);
    } finally { this.restore(); }
    return true;
  }
}
