// Port of GraphicsTest.kt — renders every theme/card/animation with a real Canvas 2D implementation
// (@napi-rs/canvas in Node, the same Canvas2DOverlay the PWA uses) and checks pixels.
import { describe, expect, it } from 'vitest';
import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DemoMatch, Ev, Ball } from '../src/core/scoring';
import type { HighlightType } from '../src/core/scoring/state';
import {
  CARD_TYPE_LIST, Canvas2DOverlay, OverlayComposer, Text, Themes, animationSettings, defaultAnimations, graphicsFromJson,
  graphicsSettings, graphicsToJson, type Align, type FontWeight,
} from '../src/core/overlay';

const outDir = join(__dirname, '..', 'test-output', 'previews');
mkdirSync(outDir, { recursive: true });

const chaseState = () => DemoMatch.play(7, DemoMatch.config(), 87);

class RecCanvas extends Canvas2DOverlay {
  texts: string[] = [];
  override drawText(text: string, x: number, y: number, size: number, color: number, weight?: FontWeight, align?: Align) {
    this.texts.push(text);
    super.drawText(text, x, y, size, color, weight, align);
  }
}

function overlayOnly(w: number, h: number, draw: (c: RecCanvas) => void) {
  const cv = createCanvas(w, h);
  const g = cv.getContext('2d');
  const c = new RecCanvas(g as unknown as CanvasRenderingContext2D);
  draw(c);
  return { cv, g, c, data: g.getImageData(0, 0, w, h).data, w, h };
}
type Img = ReturnType<typeof overlayOnly>;
const alphaAt = (img: Img, x: number, y: number) => img.data[(y * img.w + x) * 4 + 3];

function bounds(img: Img): number[] | null {
  let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
  for (let y = 0; y < img.h; y += 2) for (let x = 0; x < img.w; x += 2) {
    if (alphaAt(img, x, y) > 8) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  }
  return maxX < 0 ? null : [minX, minY, maxX, maxY];
}

/** Composites over a fake field background and writes a PNG preview for review. */
function save(img: Img, name: string) {
  const { w, h } = img;
  const bg = createCanvas(w, h);
  const g = bg.getContext('2d') as SKRSContext2D;
  let grad = g.createLinearGradient(0, 0, 0, h * 0.35);
  grad.addColorStop(0, 'rgb(120,170,220)'); grad.addColorStop(1, 'rgb(190,215,235)');
  g.fillStyle = grad; g.fillRect(0, 0, w, h * 0.35);
  grad = g.createLinearGradient(0, h * 0.35, 0, h);
  grad.addColorStop(0, 'rgb(46,120,52)'); grad.addColorStop(1, 'rgb(70,150,70)');
  g.fillStyle = grad; g.fillRect(0, h * 0.35, w, h);
  g.fillStyle = 'rgb(196,170,120)';
  g.beginPath(); g.moveTo(w * 0.47, h * 0.4); g.lineTo(w * 0.53, h * 0.4); g.lineTo(w * 0.58, h); g.lineTo(w * 0.42, h); g.closePath(); g.fill();
  g.drawImage(img.cv, 0, 0);
  writeFileSync(join(outDir, `${name}.png`), bg.toBuffer('image/png'));
}

describe('Broadcast graphics', () => {
  it('Pocket scorebar follows real scoring and manual presentation cues do not change the score', () => {
    const engine = chaseState();
    const composer = new OverlayComposer();
    composer.update(engine.state, 0);
    if (engine.state.pending === 'SELECT_BOWLER') {
      const bowler = engine.config.team(engine.state.current!.bowlingTeamId).players.find((p) => engine.wouldAccept(Ev.changeBowler('select', 0, p.id)) == null)!;
      engine.apply(Ev.changeBowler('select', 0, bowler.id));
      composer.update(engine.state, 0);
    }
    const previousOverRuns = engine.state.current!.overs.at(-1)?.runs ?? 0;
    expect(engine.apply(Ev.ball('boundary', 0, Ball.runs(4))).kind).toBe('Applied');
    composer.update(engine.state, 100);
    expect(composer.broadcastData!.inningsAnalysis()!.overs.at(-1)!.runs).toBe(previousOverRuns + 4);
    const img = overlayOnly(1920, 1080, (c) => composer.render(c, 1920, 1080, 200));
    expect(img.c.texts).toContain(composer.broadcastData!.scoreText);
    const before = engine.state.eventCount;
    composer.showCard('TARGET', 200, 3000);
    composer.trigger('SIX');
    overlayOnly(1920, 1080, (c) => composer.render(c, 1920, 1080, 1600));
    expect(engine.state.eventCount).toBe(before);
    engine.undo();
    composer.update(engine.state, 2000);
    expect(composer.broadcastData!.runs).toBe(engine.state.current!.runs);
    expect(composer.broadcastData!.inningsAnalysis()!.overs.at(-1)!.runs).toBe(previousOverRuns);
  });
  it('every theme renders inside the frame in landscape and portrait', () => {
    const engine = chaseState();
    const sizes: [number, number][] = [[1920, 1080], [1280, 720], [854, 480], [1080, 1920], [720, 1280]];
    const signatures = new Set<string>();
    for (const theme of Themes.ALL) {
      const composer = new OverlayComposer(graphicsSettings({ themeId: theme.id }));
      composer.update(engine.state, 0);
      for (const [w, h] of sizes) {
        const img = overlayOnly(w, h, (c) => composer.render(c, w, h, 1000));
        const b = bounds(img);
        expect(b, `${theme.id} ${w}x${h} drew nothing`).not.toBeNull();
        const edge = Math.trunc(Math.min(w, h) * 0.02);
        expect(b![0] >= edge && b![2] <= w - edge && b![3] <= h - edge, `${theme.id} ${w}x${h} touches the edge: ${b}`).toBe(true);
        if (w === 1920 || (w === 1080 && h === 1920)) save(img, `theme-${theme.id}-${w}x${h}`);
        if (w === 1920) {
          let sig = '';
          for (let y = Math.trunc(h * 0.75); y < h; y += 23) for (let x = 0; x < w; x += 37) {
            const i = (y * w + x) * 4;
            sig += img.data[i] + ',' + img.data[i + 1] + ',' + img.data[i + 2] + ',' + img.data[i + 3] + ';';
          }
          signatures.add(sig);
        }
      }
    }
    expect(signatures.size, 'all themes must be visually distinct').toBe(Themes.ALL.length);
  }, 120_000);

  it('background stays transparent where nothing is drawn', () => {
    const composer = new OverlayComposer(graphicsSettings({ themeId: Themes.INTERNATIONAL_MODERN.id }));
    composer.update(chaseState().state, 0);
    const img = overlayOnly(1920, 1080, (c) => composer.render(c, 1920, 1080, 1000));
    for (const [x, y] of [[960, 300], [1700, 100], [960, 600], [100, 600]]) expect(alphaAt(img, x, y), `pixel ${x},${y}`).toBe(0);
  });

  it('event animations play for new balls only and undo cancels them', () => {
    const engine = chaseState();
    const composer = new OverlayComposer(graphicsSettings({ themeId: Themes.NIGHT_CRICKET.id }));
    composer.update(engine.state, 0);
    expect(composer.isAnimating(0)).toBe(false);
    if (engine.state.pending === 'SELECT_BOWLER') {
      const inn = engine.state.current!;
      const team = engine.config.team(inn.bowlingTeamId);
      const b = team.players.find((p) => engine.wouldAccept(Ev.changeBowler('p', 0, p.id)) == null)!;
      engine.apply(Ev.changeBowler('bw', 0, b.id));
      composer.update(engine.state, 0);
    }
    expect(engine.apply(Ev.ball('six', 0, Ball.runs(6))).kind).toBe('Applied');
    composer.update(engine.state, 100);
    expect(composer.isAnimating(100)).toBe(true);
    const rec = overlayOnly(1920, 1080, (c) => composer.render(c, 1920, 1080, 200));
    const r2 = overlayOnly(1920, 1080, (c) => composer.render(c, 1920, 1080, 1500));
    expect(r2.c.texts).toContain('SIX');
    expect(bounds(rec)).not.toBeNull();
    engine.undo();
    composer.update(engine.state, 1600);
    const r3 = overlayOnly(1920, 1080, (c) => composer.render(c, 1920, 1080, 1700));
    expect(r3.c.texts).not.toContain('SIX');
    composer.trigger('FOUR', 'Test', 2000);
    overlayOnly(10, 10, (c) => composer.render(c, 10, 10, 2000));
    expect(composer.isAnimating(2500)).toBe(true);
    overlayOnly(10, 10, (c) => composer.render(c, 10, 10, 2000 + 3100));
    expect(composer.isAnimating(2000 + 3100)).toBe(false);
  });

  it('renders animation and card previews', () => {
    const engine = chaseState();
    const types: HighlightType[] = ['SIX', 'FOUR', 'WICKET', 'FREE_HIT', 'HUNDRED', 'FIFTY', 'FIVE_WICKETS', 'END_OF_OVER'];
    [Themes.BROADCAST_NAVY, Themes.INTERNATIONAL_MODERN, Themes.GOLD_CHAMPIONSHIP, Themes.RED_SPORTS].forEach((theme, i) => {
      for (const type of types) {
        const composer = new OverlayComposer(graphicsSettings({ themeId: theme.id }));
        composer.update(engine.state, 0);
        composer.trigger(type, type === 'END_OF_OVER' ? 'Over 15: 11 runs  •  MGF 132/4' : 'Muhammad Abdullah Shafique  64 (41)', 0);
        overlayOnly(4, 4, (c) => composer.render(c, 4, 4, 0));
        const img = overlayOnly(1920, 1080, (c) => composer.render(c, 1920, 1080, 1400));
        expect(bounds(img)).not.toBeNull();
        if (i === 0 || type === 'SIX' || type === 'WICKET') save(img, `anim-${type.toLowerCase()}-${theme.id}`);
      }
    });
    const s = engine.state;
    for (const card of CARD_TYPE_LIST) {
      for (const theme of [Themes.BROADCAST_NAVY, Themes.PROFESSIONAL_BLUE, Themes.LOCAL_TOURNAMENT]) {
        const composer = new OverlayComposer(graphicsSettings({ themeId: theme.id }));
        composer.update(s, 0);
        composer.showCard(card, 0, null, s.current?.strikerId ?? null);
        for (const [w, h] of [[1920, 1080], [1080, 1920]]) {
          const img = overlayOnly(w, h, (c) => composer.render(c, w, h, 1000));
          const b = bounds(img)!;
          expect(b[2] < w && b[3] < h, `${card} ${w}x${h} out of frame ${b}`).toBe(true);
          if (theme === Themes.BROADCAST_NAVY || theme === Themes.PROFESSIONAL_BLUE || card === 'PLAYING_XI_A') save(img, `card-${card.toLowerCase()}-${theme.id}-${w}x${h}`);
        }
      }
    }
  }, 120_000);

  it('long names are fitted, not overflowed', () => {
    const g = createCanvas(10, 10).getContext('2d') as unknown as CanvasRenderingContext2D;
    const inner = new Canvas2DOverlay(g);
    const drawn: [string, number, number][] = [];
    let sx = 1;
    const stack: number[] = [];
    const rec = Object.assign(Object.create(inner), {
      save: () => { stack.push(sx); },
      restore: () => { sx = stack.pop()!; },
      scale: (k: number) => { sx *= k; },
      drawText: (text: string, _x: number, _y: number, size: number) => { drawn.push([text, size, sx]); },
      measureText: (text: string, size: number, weight?: FontWeight) => inner.measureText(text, size, weight),
    });
    const name = 'Muhammad Abdullah Shafique Khan Niazi Jr.';
    Text.fit(rec, name, 0, 0, 30, 0, 200);
    expect(drawn.length).toBe(1);
    const [text, size, k] = drawn[0];
    expect(inner.measureText(text, size, 'BOLD') * k).toBeLessThanOrEqual(200.5);
    expect(size).toBeGreaterThanOrEqual(30 * 0.7 - 0.01);
    expect(Text.shortName(name)).toBe('M. A. S. K. N. Jr.');
  });

  it('settings export/import round trip and clamp', () => {
    const s = graphicsSettings({
      themeId: Themes.RED_SPORTS.id, showBowler: false, offsetX: 40, scale: 1.2, opacity: 0.9,
      animations: { ...defaultAnimations(), SIX: animationSettings({ enabled: true, durationMs: 5000, enter: 'SLIDE', exit: 'WIPE' }) },
      teamColorOverrides: { cl: 0xff123456 },
    });
    const back = graphicsFromJson(graphicsToJson(s));
    expect(back).toEqual(s);
    const hacked = graphicsFromJson(graphicsToJson(s).replace('"scale":1.2', '"scale":99').replace('red_sports', 'nope'));
    expect(hacked.scale).toBe(1.6);
    expect(hacked.themeId).toBe(Themes.BROADCAST_NAVY.id);
    expect(() => graphicsFromJson('{"format":"other"}')).toThrow();
  });

  it('theme switch and hidden elements', () => {
    const composer = new OverlayComposer();
    composer.update(chaseState().state, 0);
    const v = composer.version;
    composer.settings = { ...composer.settings, themeId: Themes.PREMIUM_DARK.id };
    expect(composer.version).toBeGreaterThan(v);
    composer.settings = { ...composer.settings, showScorebar: false, showTitleBug: false };
    const img = overlayOnly(1920, 1080, (c) => composer.render(c, 1920, 1080, 1000));
    expect(bounds(img)).toBeNull();
  });

  it('rendering budget (1280x720 with animation)', () => {
    const composer = new OverlayComposer(graphicsSettings({ themeId: Themes.NIGHT_CRICKET.id }));
    composer.update(chaseState().state, 0);
    composer.trigger('SIX', 'Test', 0);
    const cv = createCanvas(1280, 720);
    const c = new Canvas2DOverlay(cv.getContext('2d') as unknown as CanvasRenderingContext2D);
    for (let i = 0; i < 10; i++) { cv.getContext('2d').clearRect(0, 0, 1280, 720); composer.render(c, 1280, 720, 500 + i); }
    const t0 = performance.now();
    for (let i = 0; i < 30; i++) { cv.getContext('2d').clearRect(0, 0, 1280, 720); composer.render(c, 1280, 720, 600 + i * 33); }
    const perFrame = (performance.now() - t0) / 30;
    console.log(`overlay render 1280x720 with animation: ${perFrame.toFixed(1)} ms/frame`);
    expect(perFrame).toBeLessThan(60);
  });
});
