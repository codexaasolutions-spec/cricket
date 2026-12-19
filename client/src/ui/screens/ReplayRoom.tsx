/* Replay room: review any ball or moment of the match with zoom, slow motion and single frames, and put it on air. */
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { useT } from '../../i18n';
import { wt } from '../../i18n/web';
import { useNow, useObservable } from '../hooks';
import { Chip, ConfirmDialog } from '../components/common';
import type { LiveMatch } from '../../app/live';
import type { BroadcastEngine } from '../../broadcast/engine';
import { archiveTime, ballWindow, type TimeRange } from '../../broadcast/replayArchive';
import { MAX_ZOOM } from '../../broadcast/replayDeck';
import type { BallRecord, MatchState } from '../../core/scoring';

const SPEEDS = [1, 0.5, 0.25, 0.1];
const LAST_MOMENT_MS = 20_000;

/** Remembers when each ball is scored while the camera runs; that is how a ball is found in the video. */
export function useBallMarks(lm: LiveMatch, engine: BroadcastEngine) {
  useEffect(() => {
    const known = new Set(lm.state.value.innings.flatMap((i) => i.balls.map((b) => b.eventId)));
    return lm.state.subscribe((s) => {
      for (const i of s.innings) for (const b of i.balls) if (!known.has(b.eventId)) { known.add(b.eventId); engine.archive.mark(b.eventId); }
    });
  }, [lm, engine]);
}

interface BallClip { ball: BallRecord; innings: number; range: TimeRange }

/** Balls with a known time, oldest first. */
function ballClips(state: MatchState, marks: ReadonlyMap<string, number>): BallClip[] {
  const out: BallClip[] = [];
  let previous: number | null = null;
  state.innings.forEach((inn, innings) => inn.balls.forEach((ball) => {
    const at = marks.get(ball.eventId);
    if (at == null) return;
    out.push({ ball, innings, range: ballWindow(at, previous) });
    previous = at;
  }));
  return out;
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-GB');
const size = (bytes: number) => (bytes > 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);

export function ReplayRoom({ lm, engine }: { lm: LiveMatch; engine: BroadcastEngine }) {
  const t = useT();
  const { deck, archive } = engine;
  const state = useObservable(lm.state);
  const d = useObservable(deck.state);
  const now = useNow(1000);
  const [over, setOver] = useState<string | null>(null);
  const [draw, setDraw] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [moment, setMoment] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const posRef = useRef<HTMLInputElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const W = engine.outputWidth, H = engine.outputHeight;

  const clips = useMemo(() => ballClips(state, archive.marks), [state, archive, now]);
  const overs = useMemo(() => {
    const m = new Map<string, BallClip[]>();
    for (const c of clips) { const k = `${c.innings}.${c.ball.overIndex}`; m.set(k, [...(m.get(k) ?? []), c]); }
    return m;
  }, [clips]);
  const shownOver = over && overs.has(over) ? over : [...overs.keys()].at(-1) ?? null;
  const range = archive.range;

  // Closing the room always brings the live picture back.
  useEffect(() => () => { deck.pause(); deck.setOnAir(false); }, [deck]);

  useEffect(() => {
    const g = canvasRef.current?.getContext('2d', { alpha: false });
    if (!g) return;
    let raf = 0;
    const paint = () => {
      raf = requestAnimationFrame(paint);
      deck.draw(g, W, H, performance.now());
      const s = deck.state.value;
      if (posRef.current) posRef.current.value = String(deck.pos - s.from);
      if (timeRef.current) timeRef.current.textContent = `${((deck.pos - s.from) / 1000).toFixed(2)} / ${((s.to - s.from) / 1000).toFixed(1)} s`;
    };
    paint();
    return () => cancelAnimationFrame(raf);
  }, [deck, W, H]);

  const open = (r: TimeRange, label: string) => { setMessage(null); if (!archive.has(r) || !deck.open(r, label)) setMessage(wt(t, 'replay_no_video')); };
  const openBall = (c: BallClip) => open(c.range, `${c.ball.overBallText()}  ${c.ball.label}`);
  const lastMoment = () => { const n = archiveTime(); open({ from: n - LAST_MOMENT_MS, to: n }, wt(t, 'replay_last_moment')); };

  /* One finger moves the picture (or draws), two fingers or the wheel zoom. */
  const pointers = useRef(new Map<number, [number, number]>());
  const at = (e: { clientX: number; clientY: number }): [number, number] => { const r = canvasRef.current!.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
  const toPicture = ([x, y]: [number, number]): [number, number] => { const s = deck.state.value; return [s.cx + (x - 0.5) / s.zoom, s.cy + (y - 0.5) / s.zoom]; };
  const zoomAt = (zoom: number, p: [number, number]) => {
    const [px, py] = toPicture(p), z = Math.max(1, Math.min(MAX_ZOOM, zoom));
    deck.setView(z, px - (p[0] - 0.5) / z, py - (p[1] - 0.5) / z);
  };
  const down = (e: RPointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, at(e));
    if (draw && pointers.current.size === 1) deck.strokes.push([toPicture(at(e))]);
  };
  const move = (e: RPointerEvent) => {
    const before = pointers.current.get(e.pointerId);
    if (!before) return;
    const p = at(e), s = deck.state.value, other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
    pointers.current.set(e.pointerId, p);
    if (other) {
      const dist = (a: [number, number]) => Math.hypot((a[0] - other[0]) * W, (a[1] - other[1]) * H);
      if (dist(before) > 1) zoomAt((s.zoom * dist(p)) / dist(before), [(p[0] + other[0]) / 2, (p[1] + other[1]) / 2]);
    } else if (draw) deck.strokes.at(-1)?.push(toPicture(p));
    else deck.setView(s.zoom, s.cx - (p[0] - before[0]) / s.zoom, s.cy - (p[1] - before[1]) / s.zoom);
  };
  const up = (e: RPointerEvent) => pointers.current.delete(e.pointerId);
  useEffect(() => {
    const c = canvasRef.current;
    const wheel = (e: WheelEvent) => { e.preventDefault(); zoomAt(deck.state.value.zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2), at(e)); };
    c?.addEventListener('wheel', wheel, { passive: false });
    return () => c?.removeEventListener('wheel', wheel);
  });

  const ready = d.to > 0;
  const btn = 'btn btn-outline';
  return (
    <section className="cue-bank mb-3" aria-label={wt(t, 'replay_room')}>
      <p className="mb-2 text-[13px] text-muted">{wt(t, 'replay_room_hint')}</p>
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-signal" disabled={!clips.length} onClick={() => { const c = clips.at(-1); if (c) { setOver(null); openBall(c); } }}>{wt(t, 'replay_last_ball')}</button>
        <button className={btn} disabled={!range} onClick={lastMoment}>{wt(t, 'replay_last_moment')}</button>
        <select className="input !w-auto" aria-label={wt(t, 'replay_over', '')} value={shownOver ?? ''} disabled={!overs.size} onChange={(e) => setOver(e.target.value)}>
          {[...overs].map(([k, list]) => <option key={k} value={k}>{state.innings.length > 1 ? `${wt(t, 'replay_innings', list[0].innings + 1)} · ` : ''}{wt(t, 'replay_over', list[0].ball.overIndex + 1)}</option>)}
        </select>
      </div>
      {shownOver && <div className="scroll-x flex gap-1.5 py-2" dir="ltr">
        {overs.get(shownOver)!.map((c) => <Chip key={c.ball.eventId} selected={d.label.startsWith(`${c.ball.overBallText()}  `) && d.from <= c.range.to && d.to >= c.range.from} onClick={() => openBall(c)}><span className="num">{c.ball.overBallText()}</span> <b>{c.ball.label}</b></Chip>)}
      </div>}
      {message && <p className="py-1 text-signal" role="status">{message}</p>}

      <div className={`mt-2 ${ready ? '' : 'hidden'}`}>
        <div className="monitor-label"><span>{d.label || wt(t, 'replay')}</span><span className={d.onAir ? 'font-bold text-wicket' : ''}>{wt(t, d.onAir ? 'replay_on_air' : 'replay_off_air')}</span></div>
        <canvas ref={canvasRef} width={W} height={H} className={`block w-full touch-none bg-black ${draw ? 'cursor-crosshair' : 'cursor-grab'} ${d.onAir ? 'outline outline-2 outline-wicket' : ''}`}
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDoubleClick={(e) => { if (!draw) zoomAt(d.zoom > 1 ? 1 : 3, at(e)); }} />
        <div dir="ltr">
          <input ref={posRef} type="range" aria-label="position" className="mt-2 w-full accent-[var(--color-signal)]" min={0} max={Math.max(1, d.to - d.from)} step={1} defaultValue={0}
            onPointerDown={() => deck.pause()} onChange={(e) => { deck.pause(); deck.seek(d.from + Number(e.target.value)); }} />
          <div className="flex flex-wrap items-center gap-1.5">
            <button className={btn} aria-label={wt(t, 'replay_frame_back')} title={wt(t, 'replay_frame_back')} onClick={() => void deck.step(-1)}>◀|</button>
            <button className="btn btn-signal" onClick={() => (d.playing ? deck.pause() : deck.play())}>{wt(t, d.playing ? 'replay_pause' : 'replay_play')}</button>
            <button className={btn} aria-label={wt(t, 'replay_frame_next')} title={wt(t, 'replay_frame_next')} onClick={() => void deck.step(1)}>|▶</button>
            <span ref={timeRef} className="num text-[13px] text-muted" />
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pt-2" role="group" aria-label={wt(t, 'replay_speed')}>
            {SPEEDS.map((v) => <Chip key={v} selected={d.speed === v} onClick={() => deck.setSpeed(v)}>{v}x</Chip>)}
            <Chip selected={d.loop} onClick={() => deck.setLoop(!d.loop)}>{wt(t, 'replay_loop')}</Chip>
          </div>
          <label className="flex items-center gap-2 pt-2">
            <span className="w-14 text-muted">{t('zoom')}</span>
            <input type="range" className="flex-1 accent-[var(--color-pitch)]" min={1} max={MAX_ZOOM} step={0.1} value={d.zoom} onChange={(e) => deck.setView(Number(e.target.value), d.cx, d.cy)} />
            <span className="num w-12">{d.zoom.toFixed(1)}x</span>
          </label>
        </div>
        <p className="text-[12px] text-muted">{wt(t, 'replay_zoom_hint')}</p>
        <div className="flex flex-wrap gap-1.5 pt-2">
          <button className={btn} disabled={d.zoom === 1} onClick={() => deck.setView(1, 0.5, 0.5)}>{wt(t, 'replay_reset_zoom')}</button>
          <button className={`btn ${draw ? 'btn-signal' : 'btn-outline'}`} aria-pressed={draw} onClick={() => { if (!draw) deck.pause(); setDraw(!draw); }}>{wt(t, 'replay_draw')}</button>
          <button className={btn} onClick={() => { deck.strokes = []; }}>{wt(t, 'replay_draw_clear')}</button>
          <button className={btn} onClick={() => deck.setRange(d.from - 5000, d.to)}>{wt(t, 'replay_earlier')}</button>
          <button className={btn} onClick={() => deck.setRange(d.from, d.to + 5000)}>{wt(t, 'replay_later')}</button>
        </div>
        <button className={`btn mt-3 w-full !font-bold ${d.onAir ? 'btn-signal' : 'btn-live'}`} onClick={() => deck.setOnAir(!d.onAir)}>{wt(t, d.onAir ? 'replay_back_live' : 'replay_take_air')}</button>
      </div>

      {range && <details className="pt-3">
        <summary className="cursor-pointer text-muted">{wt(t, 'replay_any_moment')}</summary>
        <div dir="ltr" className="flex items-center gap-2 pt-2">
          <input type="range" aria-label={wt(t, 'replay_any_moment')} className="flex-1 accent-[var(--color-pitch)]" min={range.from} max={range.to} step={1000} value={moment ?? range.to} onChange={(e) => setMoment(Number(e.target.value))} />
          <span className="num">{clock(moment ?? range.to)}</span>
        </div>
        <button className={`${btn} mt-2`} onClick={() => { const m = moment ?? range.to; open({ from: m - 2000, to: m + 15_000 }, clock(m)); }}>{wt(t, 'replay_open_moment')}</button>
        <p className="pt-3 text-[13px] text-muted">{wt(t, 'replay_stored', size(archive.bytes))}. {wt(t, 'replay_keep_note')}</p>
        <button className="btn btn-text !px-0 !text-wicket" onClick={() => setDeleting(true)}>{wt(t, 'replay_delete')}</button>
      </details>}
      {deleting && <ConfirmDialog title={wt(t, 'replay_delete')} text={wt(t, 'replay_delete_text')} confirm={wt(t, 'replay_delete')} destructive onConfirm={() => { deck.setOnAir(false); void archive.clear(); }} onDismiss={() => setDeleting(false)} />}
    </section>
  );
}
