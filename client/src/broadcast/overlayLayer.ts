import { Canvas2DOverlay, type ImageRegistry, type OverlayComposer } from '../core/overlay';

/** Transparent graphics raster cache. Camera frames always render; static graphics do not. */
export class OverlayLayer {
  private canvas: HTMLCanvasElement;
  private context: CanvasRenderingContext2D;
  private surface: Canvas2DOverlay;
  private version = -1;
  private imageVersion = -1;
  rasterizations = 0;
  cacheHits = 0;
  lastRenderMs = 0;
  constructor(private images: ImageRegistry, makeCanvas: () => HTMLCanvasElement = () => document.createElement('canvas')) {
    this.canvas = makeCanvas();
    this.context = this.canvas.getContext('2d')!;
    this.surface = new Canvas2DOverlay(this.context, images);
  }
  draw(output: CanvasRenderingContext2D, composer: OverlayComposer, width: number, height: number, now: number) {
    const resized = this.canvas.width !== width || this.canvas.height !== height;
    if (resized) { this.canvas.width = width; this.canvas.height = height; }
    if (resized || composer.version !== this.version || this.images.version !== this.imageVersion || composer.needsRender(now)) {
      const start = performance.now();
      this.context.clearRect(0, 0, width, height);
      this.surface.frame(() => composer.render(this.surface, width, height, now));
      this.lastRenderMs = performance.now() - start;
      this.version = composer.version; this.imageVersion = this.images.version; this.rasterizations++;
    } else this.cacheHits++;
    output.drawImage(this.canvas, 0, 0);
  }
  release() { this.canvas.width = 0; this.canvas.height = 0; }
}
