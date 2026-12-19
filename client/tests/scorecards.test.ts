// Full TV scorecard: a finished match can be put on air, and it never covers live play.
import { describe, expect, it } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ball, DemoMatch, Ev } from '../src/core/scoring';
import { Canvas2DOverlay, OverlayComposer } from '../src/core/overlay';
import { scorecardCues } from '../src/core/overlay/scorecards';

const out = join(__dirname, '..', 'test-output', 'previews');
mkdirSync(out, { recursive: true });

function frameAt(c: OverlayComposer, now: number, w = 1920, h = 1080, file?: string) {
  const cv = createCanvas(w, h);
  const texts: string[] = [];
  class Rec extends Canvas2DOverlay {
    override drawText(...a: Parameters<Canvas2DOverlay['drawText']>) { texts.push(a[0]); super.drawText(...a); }
  }
  c.render(new Rec(cv.getContext('2d') as unknown as CanvasRenderingContext2D), w, h, now);
  if (file) writeFileSync(join(out, file), cv.toBuffer('image/png'));
  return texts.join(' | ');
}

describe('Full scorecard on air', () => {
  it('a finished match plays result, summary and every innings, then loops until hidden', () => {
    const engine = DemoMatch.play(7, DemoMatch.config(), 100_000);
    expect(engine.state.status).toBe('COMPLETED');
    const c = new OverlayComposer();
    c.update(engine.state, 0);
    const cues = scorecardCues(c.broadcastData!);
    expect(cues.map((q) => `${q.type}${q.arg ?? ''}`)).toEqual(['MATCH_RESULT', 'MATCH_SUMMARY', 'BATTING_SCORECARD0', 'BOWLING_SCORECARD0', 'BATTING_SCORECARD1', 'BOWLING_SCORECARD1']);
    c.playCards(cues, 0, true);
    const seen: string[] = [];
    for (let now = 0; now < 90_000; now += 100) {
      frameAt(c, now, 32, 18);
      const k = c.currentCard;
      if (k && seen.at(-1) !== k) seen.push(k);
    }
    expect(seen.slice(0, 7)).toEqual(['MATCH_RESULT', 'MATCH_SUMMARY', 'BATTING_SCORECARD', 'BOWLING_SCORECARD', 'BATTING_SCORECARD', 'BOWLING_SCORECARD', 'MATCH_RESULT']);
    c.hideCard(90_000);
    frameAt(c, 91_000, 32, 18); frameAt(c, 92_000, 32, 18);
    expect(c.currentCard).toBeNull();
    for (const [type, arg] of [['MATCH_SUMMARY', null], ['BATTING_SCORECARD', '0'], ['BOWLING_SCORECARD', '1']] as const) for (const [w, h] of [[1920, 1080], [1080, 1920]]) {
      const c2 = new OverlayComposer();
      c2.update(engine.state, 0);
      c2.showCard(type, 0, null, arg);
      const text = frameAt(c2, 1000, w, h, `full-${type.toLowerCase()}-${w}x${h}.png`);
      if (type === 'BATTING_SCORECARD') expect(text).toContain(c2.broadcastData!.scorecards()[0].card.total);
    }
  }, 60_000);

  it('the next ball takes the scorecard off air', () => {
    const engine = DemoMatch.play(7, DemoMatch.config(), 87);
    const c = new OverlayComposer();
    if (engine.state.pending === 'SELECT_BOWLER') {
      const p = engine.config.team(engine.state.current!.bowlingTeamId).players.find((q) => engine.wouldAccept(Ev.changeBowler('b', 0, q.id)) == null)!;
      engine.apply(Ev.changeBowler('b', 0, p.id));
    }
    c.update(engine.state, 0);
    c.playCards(scorecardCues(c.broadcastData!), 0, true);
    frameAt(c, 1000, 32, 18);
    expect(engine.apply(Ev.ball('x', 0, Ball.runs(1))).kind).toBe('Applied');
    c.update(engine.state, 2000);
    frameAt(c, 2500, 32, 18);
    expect(c.isPlayingCards).toBe(false);
    expect(c.currentCard).toBeNull();
  });
});
