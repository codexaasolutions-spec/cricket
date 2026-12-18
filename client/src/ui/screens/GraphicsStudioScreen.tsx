/* Port of GraphicsStudioScreen.kt: live overlay preview, themes, elements, layout, animations, team colours, looks, JSON import/export. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useT } from '../../i18n';
import { wt } from '../../i18n/web';
import { useServices } from '../services';
import { useObservable } from '../hooks';
import { Chip, ScreenScaffold, SectionLabel, Slider, Switch, SwitchRow, TextField } from '../components/common';
import { TEAM_PALETTE } from './TeamScreens';
import { cardLabel } from './BroadcastStudioScreen';
import {
  CARD_TYPE_LIST, Canvas2DOverlay, ImageRegistry, MOTIONS, OverlayComposer, Themes, graphicsFromJson, graphicsSettings, graphicsToJson,
  type AnimationSettings, type GraphicsSettings,
} from '../../core/overlay';
import { DemoMatch, type HighlightType } from '../../core/scoring';
import { pickFile } from '../images';
import { downloadBlob } from '../../export/exporter';

const css = (argb: number) => `#${((argb >>> 0) & 0xffffff).toString(16).padStart(6, '0')}`;
const PREVIEW_HIGHLIGHTS: HighlightType[] = ['FOUR', 'SIX', 'WICKET', 'FREE_HIT', 'FIFTY', 'HUNDRED', 'FIVE_WICKETS', 'HAT_TRICK', 'END_OF_OVER', 'INNINGS_BREAK', 'MATCH_WON', 'NO_BALL', 'WIDE'];

export function GraphicsStudioScreen() {
  const t = useT();
  const s = useServices();
  const saved = useObservable(s.settings.graphics);
  const looks = useObservable(s.settings.looks);
  const live = useObservable(s.live);
  const [g, setG] = useState<GraphicsSettings>(saved);
  const [portrait, setPortrait] = useState(false);
  const [lookName, setLookName] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  // The preview uses the open match if there is one, otherwise clearly labelled sample data.
  const previewState = useMemo(() => live?.state.value ?? DemoMatch.play(7, DemoMatch.config(), 87).state, [live]);
  const composer = useMemo(() => new OverlayComposer(g), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { composer.update(previewState, performance.now()); }, [composer, previewState]);
  useEffect(() => { composer.settings = g; }, [composer, g]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const images = useMemo(() => new ImageRegistry(), []);

  // Team logos for the preview of a real match.
  useEffect(() => {
    let alive = true;
    (async () => {
      for (const team of [previewState.config.teamA, previewState.config.teamB]) {
        const blob = await s.repo.image(team.logoPath);
        if (blob && alive) { try { images.set(`team:${team.id}`, await createImageBitmap(blob)); } catch { /* broken */ } }
      }
    })();
    return () => { alive = false; };
  }, [previewState, s, images]);

  const outW = portrait ? 1080 : 1920;
  const outH = portrait ? 1920 : 1080;
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d')!;
    const overlay = new Canvas2DOverlay(ctx, images);
    let raf = 0;
    let drawnVersion = -1, drawnImages = -1;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      // Static graphics are not re-rasterised every display frame; only a change or a running animation repaints.
      const now = performance.now();
      if (composer.version === drawnVersion && images.version === drawnImages && !composer.needsRender(now)) return;
      drawnVersion = composer.version; drawnImages = images.version;
      const k = c.width / outW;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const grad = ctx.createLinearGradient(0, 0, 0, c.height);
      grad.addColorStop(0, '#7FB0D8'); grad.addColorStop(0.33, '#C4DCEC'); grad.addColorStop(0.66, '#2E7834'); grad.addColorStop(1, '#479646');
      ctx.fillStyle = grad; ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = '#C4AA78'; ctx.fillRect(c.width * 0.45, c.height * 0.4, c.width * 0.1, c.height * 0.6);
      ctx.scale(k, k);
      try { composer.render(overlay, outW, outH, now); } catch { /* keep the preview alive */ }
      // If render() advanced the schedule it bumped the version, so the next frame repaints once more.
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [composer, images, outW, outH]);

  const apply = () => { s.settings.updateGraphics(g); setMessage(t('saved_applied')); };
  const setAnim = (type: HighlightType, a: AnimationSettings) => setG({ ...g, animations: { ...g.animations, [type]: a } });
  const animTypes = (Object.keys(g.animations) as HighlightType[]).sort();
  const teams = [previewState.config.teamA, previewState.config.teamB];
  const pxW = portrait ? 540 : 1280;

  return (
    <ScreenScaffold title={t('graphics_studio')} wide actions={<button className="btn btn-text" onClick={apply}>{t('apply')}</button>}>
      <div className={`grid gap-4 ${portrait ? 'lg:grid-cols-[360px_1fr]' : 'xl:grid-cols-[1.3fr_1fr]'}`}>
        <div className="min-w-0 lg:sticky lg:top-16 lg:self-start">
          <div className={`relative mx-auto overflow-hidden rounded ${portrait ? 'max-w-[360px]' : ''}`}>
            <canvas ref={canvasRef} width={pxW} height={Math.round(pxW * outH / outW)} className="block h-auto w-full" aria-label="Graphics preview" />
            {!live && <span className="absolute end-0 top-0 bg-black/50 p-1 text-[12px] text-white">{t('sample_data')}</span>}
          </div>
          <div className="scroll-x flex gap-1.5 py-1.5">
            <Chip selected={!portrait} onClick={() => setPortrait(false)}>{t('landscape')}</Chip>
            <Chip selected={portrait} onClick={() => setPortrait(true)}>{t('portrait')}</Chip>
            {PREVIEW_HIGHLIGHTS.map((h) => (
              <button key={h} className="btn btn-outline !min-h-9 shrink-0 !px-3 text-[13px]" onClick={() => { composer.clearAnimations(); composer.trigger(h, 'Sample Player  64 (41)', performance.now()); }}>{h.replace(/_/g, ' ')}</button>
            ))}
          </div>
          <div className="scroll-x flex gap-1.5">
            {CARD_TYPE_LIST.map((c) => (
              <button key={c} className="btn btn-outline !min-h-9 shrink-0 !px-3 text-[13px]" onClick={() => composer.showCard(c, performance.now(), null, previewState.current?.strikerId ?? null)}>{cardLabel(t, c)}</button>
            ))}
            <button className="btn !min-h-9 shrink-0 !px-3 text-[13px]" onClick={() => composer.hideCard(performance.now())}>{t('hide_card')}</button>
          </div>
        </div>

        <div className="min-w-0">
          <SectionLabel className="!pt-0">{t('theme')}</SectionLabel>
          <div className="grid grid-cols-2 gap-1.5">
            {Themes.ALL.map((th) => (
              <button key={th.id} type="button" className="chip justify-start" aria-pressed={g.themeId === th.id} onClick={() => setG({ ...g, themeId: th.id })}>
                <span className="h-3.5 w-3.5 shrink-0" style={{ background: css(th.accent) }} />{th.name}
              </button>
            ))}
          </div>

          <SectionLabel>{t('elements')}</SectionLabel>
          <SwitchRow label={t('show_scorebar')} value={g.showScorebar} onChange={(v) => setG({ ...g, showScorebar: v })} />
          <SwitchRow label={t('show_batters')} value={g.showBatters} onChange={(v) => setG({ ...g, showBatters: v })} />
          <SwitchRow label={t('show_bowler')} value={g.showBowler} onChange={(v) => setG({ ...g, showBowler: v })} />
          <SwitchRow label={t('show_this_over')} value={g.showThisOver} onChange={(v) => setG({ ...g, showThisOver: v })} />
          <SwitchRow label={t('show_equation')} value={g.showEquation} onChange={(v) => setG({ ...g, showEquation: v })} />
          <SwitchRow label={t('show_title_bug')} value={g.showTitleBug} onChange={(v) => setG({ ...g, showTitleBug: v })} />

          <SectionLabel>{t('layout')}</SectionLabel>
          <Row label={t('position_x')}><Range value={g.offsetX} min={-400} max={400} step={1} onChange={(v) => setG({ ...g, offsetX: v })} /></Row>
          <Row label={t('position_y')}><Range value={g.offsetY} min={-700} max={100} step={1} onChange={(v) => setG({ ...g, offsetY: v })} /></Row>
          <Row label={t('scale')}><Range value={g.scale} min={0.6} max={1.4} step={0.01} onChange={(v) => setG({ ...g, scale: v })} /></Row>
          <Row label={t('opacity')}><Range value={g.opacity} min={0.3} max={1} step={0.01} onChange={(v) => setG({ ...g, opacity: v })} /></Row>
          <Row label={t('safe_area')}><Range value={g.safeArea} min={0} max={0.1} step={0.005} onChange={(v) => setG({ ...g, safeArea: v })} /></Row>
          <Row label={t('text_size')}><Range value={g.textScale} min={0.8} max={1.3} step={0.01} onChange={(v) => setG({ ...g, textScale: v })} /></Row>

          <SectionLabel>{t('animations')}</SectionLabel>
          <Row label={t('animation_size')}><Range value={g.animationScale} min={0.6} max={1.4} step={0.01} onChange={(v) => setG({ ...g, animationScale: v })} /></Row>
          {animTypes.map((type) => {
            const a = g.animations[type]!;
            return (
              <div key={type} className="py-1">
                <div className="flex items-center"><span className="flex-1">{type.replace(/_/g, ' ')}</span><Switch label={type} checked={a.enabled} onChange={(on) => setAnim(type, { ...a, enabled: on })} /></div>
                {a.enabled && <>
                  <Slider label={t('duration_s', a.durationMs / 1000)} display="" value={a.durationMs} min={1000} max={8000} step={100} onChange={(v) => setAnim(type, { ...a, durationMs: Math.trunc(v) })} />
                  <div className="scroll-x flex items-center gap-1">
                    <span className="text-muted">{t('enter')}</span>
                    {MOTIONS.map((m) => <Chip key={`e${m}`} selected={a.enter === m} onClick={() => setAnim(type, { ...a, enter: m })}>{m}</Chip>)}
                    <span className="ps-2 text-muted">{t('exit')}</span>
                    {MOTIONS.map((m) => <Chip key={`x${m}`} selected={a.exit === m} onClick={() => setAnim(type, { ...a, exit: m })}>{m}</Chip>)}
                  </div>
                </>}
              </div>
            );
          })}

          <SectionLabel>{t('team_colours')}</SectionLabel>
          {teams.map((team) => (
            <div key={team.id} className="flex items-center gap-2 py-1">
              <span className="w-[140px] shrink-0 truncate">{team.name}</span>
              <div className="scroll-x flex items-center gap-1">
                {TEAM_PALETTE.map((c) => {
                  const sel = g.teamColorOverrides[team.id] === (c | 0) || g.teamColorOverrides[team.id] === c;
                  return <button key={c} type="button" aria-label={css(c)} aria-pressed={sel} className={`shrink-0 rounded-sm ${sel ? 'h-[34px] w-[34px] ring-2 ring-white' : 'h-7 w-7'}`} style={{ background: css(c) }}
                    onClick={() => setG({ ...g, teamColorOverrides: { ...g.teamColorOverrides, [team.id]: c | 0 } })} />;
                })}
                <button className="btn btn-text" onClick={() => { const o = { ...g.teamColorOverrides }; delete o[team.id]; setG({ ...g, teamColorOverrides: o }); }}>{t('reset')}</button>
              </div>
            </div>
          ))}

          <SectionLabel>{t('saved_looks')}</SectionLabel>
          <div className="flex items-end gap-2">
            <TextField className="flex-1" label={wt(t, 'look_name')} value={lookName} onChange={(v) => setLookName(v.slice(0, 24))} />
            <button className="btn mb-1" disabled={!lookName.trim()} onClick={() => { s.settings.saveLook(lookName.trim(), g); setLookName(''); }}>{t('save')}</button>
          </div>
          {Object.entries(looks).map(([name, json]) => (
            <div key={name} className="flex items-center">
              <span className="flex-1">{name}</span>
              <button className="btn btn-text" onClick={() => { try { setG(graphicsFromJson(json)); } catch (e) { setMessage((e as Error).message); } }}>{t('use')}</button>
              <button className="btn btn-text !text-wicket" onClick={() => s.settings.deleteLook(name)}>{t('delete')}</button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2 py-2">
            <button className="btn btn-outline" onClick={() => { downloadBlob(new Blob([graphicsToJson(g)], { type: 'application/json' }), 'pocket-cricket-graphics.json'); setMessage(t('saved')); }}>{t('export')}</button>
            <button className="btn btn-outline" onClick={async () => {
              const f = await pickFile('application/json,.json');
              if (!f) return;
              try { setG(graphicsFromJson(await f.text())); setMessage(t('imported')); } catch (e) { setMessage((e as Error).message); }
            }}>{t('import_')}</button>
            <button className="btn btn-text !text-wicket" onClick={() => setG(graphicsSettings())}>{t('reset_default')}</button>
          </div>
          {message && <p className="text-signal" role="status">{message}</p>}
          <button className="btn my-4 w-full" onClick={apply}>{t('apply')}</button>
        </div>
      </div>
    </ScreenScaffold>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <label className="flex items-center gap-2 py-0.5"><span className="w-[140px] shrink-0 text-muted">{label}</span>{children}</label>;
}
function Range({ value, min, max, step, onChange }: { value: number; min: number; max: number; step: number; onChange: (v: number) => void }) {
  return <input type="range" className="flex-1 accent-[var(--color-pitch)]" min={min} max={max} step={step} value={Math.min(max, Math.max(min, value))} onChange={(e) => onChange(Number(e.target.value))} />;
}
