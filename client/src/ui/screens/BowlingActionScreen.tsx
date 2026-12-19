/* Bowling action check: measures how far the elbow straightens, from slow-motion video of one ball (side, plus front). */
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { useT } from '../../i18n';
import { wt } from '../../i18n/web';
import { Chip, Pc, ScreenScaffold, SectionLabel } from '../components/common';
import { capture, findBowler, followArm, seekTo, type Arm, type Capture } from '../../broadcast/armFinder';
import { MIN_FRAMES, elbowBend, guessMoments, measure, type ArmFrame, type Measurement, type Point, type View } from '../../core/bowling/action';
import { downloadBlob } from '../../export/exporter';

type Joint = 'shoulder' | 'elbow' | 'wrist';
const JOINTS: Joint[] = ['shoulder', 'elbow', 'wrist'];
const COLORS: Record<Joint, string> = { shoulder: '#4dd2ff', elbow: '#ffe14d', wrist: '#ff6b81' };
const VERDICT_COLOR = { WITHIN: Pc.Pitch, UNCLEAR: Pc.Signal, SUSPECT: Pc.Wicket } as const;

interface Clip { capture: Capture; frames: ArmFrame[]; horizontal: number; release: number; confirmed: { horizontal: boolean; release: boolean }; start: { picture: number; at: Point; arm: Arm } }

const ready = (c: Clip | null): c is Clip => !!c && c.confirmed.horizontal && c.confirmed.release && c.release > c.horizontal;
const viewOf = (c: Clip): View => ({ frames: c.frames, horizontal: c.horizontal, release: c.release });

/** Beep and vibration for the operator only. */
function alarm() {
  try {
    navigator.vibrate?.([300, 120, 300]);
    const ac = new AudioContext(), osc = ac.createOscillator(), gain = ac.createGain();
    osc.frequency.value = 880; gain.gain.value = 0.25; osc.connect(gain).connect(ac.destination);
    for (let i = 0; i < 3; i++) { gain.gain.setValueAtTime(0.25, ac.currentTime + i * 0.4); gain.gain.setValueAtTime(0, ac.currentTime + i * 0.4 + 0.22); }
    osc.start(); osc.stop(ac.currentTime + 1.2); osc.onended = () => void ac.close();
  } catch { /* no sound available */ }
}

export function BowlingActionScreen() {
  const t = useT();
  const [side, setSide] = useState<Clip | null>(null);
  const [front, setFront] = useState<Clip | null>(null);
  const result = useMemo(() => (ready(side) && (!front || ready(front)) ? measure(viewOf(side), front ? viewOf(front) : null) : null), [side, front]);
  const verdict = result?.verdict;
  useEffect(() => { if (verdict === 'SUSPECT') alarm(); }, [verdict]);
  const pictures = [side, front].filter(ready).map((c) => c.release - c.horizontal + 1);
  const waiting = side != null && (!ready(side) || (front != null && !ready(front)));
  return (
    <ScreenScaffold title={wt(t, 'action_title')}>
      <p className="pt-3 text-muted">{wt(t, 'action_rule')}</p>
      <p className="pt-2 text-muted">{wt(t, 'action_how')}</p>
      <SectionLabel>{wt(t, 'action_side')}</SectionLabel>
      <ClipEditor clip={side} onChange={setSide} />
      <SectionLabel>{wt(t, 'action_front')}</SectionLabel>
      <p className="pb-2 text-[14px] text-muted">{wt(t, 'action_front_why')}</p>
      <ClipEditor clip={front} onChange={setFront} />
      {waiting && <p className="pt-4 text-signal" role="status">{wt(t, 'action_confirm_moments')}</p>}
      {!waiting && !result && pictures.length > 0 && <p className="pt-4 text-wicket" role="alert">{wt(t, 'action_too_few', Math.min(...pictures), MIN_FRAMES)}</p>}
      {result && side && <ResultPanel result={result} clip={side} allChecked={[side, front].every((c) => !c || c.frames.slice(c.horizontal, c.release + 1).every((f) => f.checked))} />}
      <p className="py-5 text-[13px] text-muted">{wt(t, 'action_disclaimer')}</p>
    </ScreenScaffold>
  );
}

function ClipEditor({ clip, onChange }: { clip: Clip | null; onChange: (c: Clip | null) => void }) {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [duration, setDuration] = useState(0);
  const [at, setAt] = useState(0);
  const [from, setFrom] = useState<number | null>(null);
  const [to, setTo] = useState<number | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  const choose = (f: File | undefined) => {
    if (!f) return;
    onChange(null); setError(null); setFrom(null); setTo(null); setAt(0); setDuration(0);
    setUrl(URL.createObjectURL(f));
  };
  const move = (v: number) => { const x = Math.max(0, Math.min(duration, v)); setAt(x); if (video.current) video.current.currentTime = x; };
  const find = async () => {
    const v = video.current;
    if (!v || from == null || to == null) return;
    setError(null); setProgress(0);
    try {
      const c = await capture(v, from, to, (p) => { if (alive.current) setProgress(p); }, () => !alive.current);
      if (!alive.current) return;
      const start = findBowler(c);
      if (!start) { setError(wt(t, 'action_none')); return; }
      onChange(makeClip(c, start));
    } catch (e) { if (alive.current) setError(wt(t, 'action_failed', (e as Error)?.message ?? String(e))); } finally { if (alive.current) setProgress(null); }
  };

  if (clip) return (
    <div>
      {clip.capture.truncated && <p className="pb-2 text-signal">{wt(t, 'action_long', clip.capture.pictures.length)}</p>}
      <Review clip={clip} onChange={onChange} />
      <button className="btn btn-text !px-0" onClick={() => onChange(null)}>{wt(t, 'action_other')}</button>
    </div>
  );
  const step = (s: number) => () => move(at + s);
  return (
    <div>
      <label className="btn btn-outline inline-flex cursor-pointer">{wt(t, 'action_choose')}
        <input type="file" accept="video/*" className="sr-only" onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ''; }} />
      </label>
      {error && <p className="pt-2 text-wicket" role="alert">{error}</p>}
      {url && <div className="pt-3">
        <video ref={video} src={url} muted playsInline preload="auto" className="block max-h-[60vh] w-full bg-black object-contain"
          onError={() => setError(wt(t, 'action_bad_video'))}
          onLoadedMetadata={(e) => { const v = e.currentTarget; if (Number.isFinite(v.duration)) setDuration(v.duration); else void seekTo(v, 1e6).then(() => { setDuration(v.duration); v.currentTime = 0; }); }} />
        {duration > 0 && <>
          <p className="py-2 text-[14px] text-muted">{wt(t, 'action_mark')}</p>
          <div dir="ltr">
            <input type="range" aria-label="video position" className="w-full accent-[var(--color-pitch)]" min={0} max={duration} step={0.001} value={at} onChange={(e) => move(Number(e.target.value))} />
            <div className="flex flex-wrap items-center gap-1.5">
              {([['−1 s', -1], ['−0.1', -0.1], ['−1/30', -1 / 30], ['+1/30', 1 / 30], ['+0.1', 0.1], ['+1 s', 1]] as const).map(([label, s]) => <button key={label} className="btn btn-outline" onClick={step(s)}>{label}</button>)}
              <span className="num text-muted">{at.toFixed(2)} s</span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 pt-2">
            <button className="btn btn-outline" onClick={() => { setFrom(at); if (to != null && to <= at) setTo(null); }}>{wt(t, 'action_start')}{from != null && ` ✓ ${from.toFixed(2)}`}</button>
            <button className="btn btn-outline" disabled={from == null || at <= from} onClick={() => setTo(at)}>{wt(t, 'action_end')}{to != null && ` ✓ ${to.toFixed(2)}`}</button>
            <button className="btn" disabled={from == null || to == null || progress != null} onClick={() => void find()}>{progress != null ? wt(t, 'action_finding', Math.round(progress * 100)) : wt(t, 'action_find')}</button>
          </div>
        </>}
      </div>}
    </div>
  );
}

function makeClip(c: Capture, start: Clip['start']): Clip {
  const frames = followArm(c, start);
  return { capture: c, frames, ...guessMoments(frames), confirmed: { horizontal: false, release: false }, start };
}

/** One picture at a time with the arm enlarged; the three joints can be dragged. */
function Review({ clip, onChange }: { clip: Clip; onChange: (c: Clip) => void }) {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [i, setI] = useState(clip.horizontal);
  const [picking, setPicking] = useState(false);
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null);
  const drag = useRef<{ joint: Joint; dx: number; dy: number } | null>(null);
  const { width: W, height: H, pictures } = clip.capture;
  const f = clip.frames[i];

  useEffect(() => {
    let current = true;
    void createImageBitmap(pictures[i].image).then((b) => { if (current) setBitmap(b); else b.close(); });
    return () => { current = false; };
  }, [i, pictures]);
  useEffect(() => () => bitmap?.close(), [bitmap]);

  // The same cut-out for the whole clip would lose the arm, so it follows the arm but keeps one size.
  const size = useMemo(() => Math.min(Math.max(W, H), Math.max(120, 1.35 * Math.max(...clip.frames.map((a) => Math.hypot(a.wrist.x - a.elbow.x, a.wrist.y - a.elbow.y) + Math.hypot(a.elbow.x - a.shoulder.x, a.elbow.y - a.shoulder.y))))), [clip.capture, clip.start]); // eslint-disable-line react-hooks/exhaustive-deps
  const center = useRef({ i: -1, x: 0, y: 0 });
  if (center.current.i !== i || !drag.current) center.current = { i, x: f.elbow.x, y: f.elbow.y };
  const PX = 720, k = picking ? PX / Math.max(W, H) : PX / size;
  const ox = picking ? 0 : center.current.x - size / 2, oy = picking ? 0 : center.current.y - size / 2;

  useEffect(() => {
    const g = canvas.current?.getContext('2d');
    if (!g || !bitmap) return;
    g.fillStyle = '#000'; g.fillRect(0, 0, PX, PX);
    g.imageSmoothingQuality = 'high';
    g.drawImage(bitmap, -ox * k, -oy * k, W * k, H * k);
    const p = (q: Point): [number, number] => [(q.x - ox) * k, (q.y - oy) * k];
    g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,.85)';
    g.beginPath(); g.moveTo(...p(f.shoulder)); g.lineTo(...p(f.elbow)); g.lineTo(...p(f.wrist)); g.stroke();
    for (const j of JOINTS) {
      const [x, y] = p(f[j]);
      g.strokeStyle = COLORS[j]; g.lineWidth = 4; g.beginPath(); g.arc(x, y, 14, 0, 7); g.stroke();
      g.fillStyle = COLORS[j]; g.beginPath(); g.arc(x, y, 2.5, 0, 7); g.fill();
    }
  });

  const pointAt = (e: RPointerEvent): Point => { const r = canvas.current!.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * PX / k + ox, y: ((e.clientY - r.top) / r.height) * PX / k + oy }; };
  const edit = (changes: Partial<ArmFrame>) => onChange({ ...clip, frames: clip.frames.map((a, n) => (n === i ? { ...a, ...changes } : a)) });
  const down = (e: RPointerEvent) => {
    const p = pointAt(e);
    if (picking) { setPicking(false); onChange(makeClip(clip.capture, { ...clip.start, picture: i, at: { x: p.x / W, y: p.y / H } })); return; }
    const near = JOINTS.map((joint) => ({ joint, d: Math.hypot(f[joint].x - p.x, f[joint].y - p.y) })).sort((a, b) => a.d - b.d)[0];
    if (near.d * k > 70) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    // Moves relative to the finger, so the finger never hides the joint by jumping onto it.
    drag.current = { joint: near.joint, dx: f[near.joint].x - p.x, dy: f[near.joint].y - p.y };
  };
  const moveTo = (e: RPointerEvent) => { const d = drag.current; if (!d) return; const p = pointAt(e); edit({ [d.joint]: { x: p.x + d.dx, y: p.y + d.dy }, checked: true }); };
  const go = (n: number) => { drag.current = null; setI(Math.max(0, Math.min(pictures.length - 1, n))); };
  const moment = (which: 'horizontal' | 'release') => onChange({ ...clip, [which]: i, confirmed: { ...clip.confirmed, [which]: true } });
  const inside = clip.frames.slice(clip.horizontal, clip.release + 1);
  const momentButton = (which: 'horizontal' | 'release', key: 'action_is_horizontal' | 'action_is_release') => (
    <button className={`btn ${clip.confirmed[which] && clip[which] === i ? '' : 'btn-outline'}`} aria-pressed={clip.confirmed[which] && clip[which] === i} onClick={() => moment(which)}>{wt(t, key)}{clip.confirmed[which] && ` ✓ #${clip[which] + 1}`}</button>
  );
  return (
    <div>
      <p className="pb-2 text-[14px] text-muted">{wt(t, 'action_review')}</p>
      <canvas ref={canvas} width={PX} height={PX} className="mx-auto block w-full max-w-[560px] touch-none bg-black" onPointerDown={down} onPointerMove={moveTo} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} />
      <div dir="ltr" className="pt-2">
        <input type="range" aria-label="picture" className="w-full accent-[var(--color-pitch)]" min={0} max={pictures.length - 1} value={i} onChange={(e) => go(Number(e.target.value))} />
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn btn-outline" aria-label="previous picture" onClick={() => go(i - 1)}>◀</button>
          <span className="num">#{i + 1}/{pictures.length}</span>
          <button className="btn btn-outline" aria-label="next picture" onClick={() => go(i + 1)}>▶</button>
          <span className="num text-muted">{elbowBend(f).toFixed(0)}°{f.checked ? ' ✓' : ''}</span>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 pt-2">
        <button className="btn" onClick={() => { edit({ checked: true }); go(i + 1); }}>{wt(t, 'action_ok_next')}</button>
        {momentButton('horizontal', 'action_is_horizontal')}
        {momentButton('release', 'action_is_release')}
      </div>
      <div className="flex flex-wrap items-center gap-2 pt-2">
        {(['RIGHT', 'LEFT'] as const).map((arm) => <Chip key={arm} selected={clip.start.arm === arm} onClick={() => { if (clip.start.arm !== arm) onChange(makeClip(clip.capture, { ...clip.start, arm })); }}>{wt(t, arm === 'LEFT' ? 'action_left' : 'action_right')}</Chip>)}
        <Chip selected={picking} onClick={() => setPicking(!picking)}>{wt(t, 'action_pick')}</Chip>
        {inside.length > 0 && <span className="text-[13px] text-muted">{wt(t, 'action_checked', inside.filter((a) => a.checked).length, inside.length)}</span>}
      </div>
    </div>
  );
}

function ResultPanel({ result: r, clip, allChecked }: { result: Measurement; clip: Clip; allChecked: boolean }) {
  const t = useT();
  const color = VERDICT_COLOR[r.verdict];
  const text = wt(t, r.verdict === 'WITHIN' ? 'action_within' : r.verdict === 'SUSPECT' ? 'action_suspect' : 'action_unclear');
  const top = Math.max(30, ...r.bend) * 1.1;
  const path = r.bend.map((b, i) => `${i ? 'L' : 'M'}${((i / (r.bend.length - 1)) * 300).toFixed(1)} ${(100 - (b / top) * 100).toFixed(1)}`).join(' ');
  const save = async () => {
    const pic = await createImageBitmap(clip.capture.pictures[clip.release].image), f = clip.frames[clip.release];
    const c = Object.assign(document.createElement('canvas'), { width: pic.width, height: pic.height + 130 }), g = c.getContext('2d')!;
    g.fillStyle = '#080f1c'; g.fillRect(0, 0, c.width, c.height); g.drawImage(pic, 0, 0); pic.close();
    g.lineWidth = 4; g.strokeStyle = '#ffe14d'; g.beginPath(); g.moveTo(f.shoulder.x, f.shoulder.y); g.lineTo(f.elbow.x, f.elbow.y); g.lineTo(f.wrist.x, f.wrist.y); g.stroke();
    g.fillStyle = color; g.font = 'bold 40px sans-serif'; g.fillText(`${r.extension.toFixed(0)}° ± ${r.uncertainty.toFixed(0)}°  ${text}`, 20, pic.height + 55, c.width - 40);
    g.fillStyle = '#b8c4d6'; g.font = '20px sans-serif'; g.fillText(wt(t, 'action_disclaimer'), 20, pic.height + 100, c.width - 40);
    c.toBlob((b) => { if (b) downloadBlob(b, 'bowling-action.png'); }, 'image/png');
  };
  return (
    <section className="panel mt-5" style={{ borderColor: color }} role={r.verdict === 'SUSPECT' ? 'alert' : 'status'} data-verdict={r.verdict} data-extension={r.extension.toFixed(1)}>
      <div className="text-muted">{wt(t, 'action_result')}</div>
      <div className="num text-[44px] font-bold" style={{ color }} dir="ltr">{r.extension.toFixed(0)}° <span className="text-[24px]">± {r.uncertainty.toFixed(0)}°</span></div>
      <div className="text-[20px] font-semibold" style={{ color }}>{text}</div>
      <p className="pt-1 text-muted">{wt(t, 'action_bend', r.bendAtStart.toFixed(0), r.bendAtRelease.toFixed(0))}</p>
      <svg viewBox="0 0 300 100" className="mt-2 h-28 w-full" preserveAspectRatio="none" aria-hidden>
        <path d={path} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
      {r.views === 1 && <p className="pt-1 text-signal">{wt(t, 'action_one_view')}</p>}
      {!allChecked && <p className="pt-1 text-signal">{wt(t, 'action_unchecked')}</p>}
      <button className="btn btn-outline mt-3" onClick={() => void save()}>{wt(t, 'action_save')}</button>
    </section>
  );
}
