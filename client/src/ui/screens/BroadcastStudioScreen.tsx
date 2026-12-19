/* Port of BroadcastStudioScreen.kt: camera preview with graphics, live controls, readiness, pairing, graphics, clips, AI. */
import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import QRCode from 'qrcode';
import { useI18n, useT, type StringKey, type T } from '../../i18n';
import { wt } from '../../i18n/web';
import { Routes, useNav } from '../router';
import { useServices } from '../services';
import { useNow, useObservable, useWakeLock } from '../hooks';
import { ConfirmDialog, Dialog, Pc, ScoreHeader, ScreenScaffold, SectionLabel, StatusDot, SwitchRow, TextField, useToast } from '../components/common';
import { ScorePad, describeForUndo } from '../components/ScorePad';
import { useLiveMatch } from './MatchHubScreen';
import type { LiveMatch } from '../../app/live';
import type { Services } from '../../app/services';
import type { HostStatus } from '../../app/pairingHost';
import { BroadcastEngine, cameraError, type EngineStatus } from '../../broadcast/engine';
import { AiAssistant, lumaToImageData, type ReviewedSuggestion } from '../../broadcast/ai';
import { runReadiness, isCritical, isHot, type ReadinessItem } from '../../broadcast/health';
import { clipSupported, cutClip } from '../../broadcast/clips';
import { probeDestination } from '../../app/gateway';
import { SecureStore } from '../../data/secure';
import { Observable } from '../../data/settings';
import { cardsFor, type CardType } from '../../core/overlay';
import { scorecardCues } from '../../core/overlay/scorecards';
import { Ball, Ev, MatchEngine, type HighlightType } from '../../core/scoring';
import { parseZones, type Suggestion } from '../../core/ai/detector';
import { downloadBlob } from '../../export/exporter';
import { ReplayRoom, useBallMarks } from './ReplayRoom';

const NO_SUGGESTION = new Observable<Suggestion | null>(null);
const NO_HISTORY = new Observable<ReviewedSuggestion[]>([]);
const NO_HOST = new Observable<HostStatus>({ running: false, online: false, room: null, devices: [], lastError: null });

export function BroadcastStudioScreen({ matchId }: { matchId: string }) {
  const t = useT();
  const { lm, failed } = useLiveMatch(matchId);
  useWakeLock(true);
  if (!lm) return <ScreenScaffold title={t('broadcast_studio')}>{failed ? <p className="pt-6 text-wicket">{t('match_not_found')}</p> : <p className="pt-6 text-muted">…</p>}</ScreenScaffold>;
  return <Studio lm={lm} />;
}

function Studio({ lm }: { lm: LiveMatch }) {
  const t = useT();
  const nav = useNav();
  const s = useServices();
  const appPrefs = useObservable(s.settings.app);
  const [engine, setEngine] = useState<BroadcastEngine | null>(null);
  const [ai, setAi] = useState<AiAssistant | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [toast, showToast] = useToast();
  useEffect(() => lm.onMessage(showToast), [lm, showToast]);

  const engineRef = useRef<BroadcastEngine | null>(null);
  const aiRef = useRef<AiAssistant | null>(null);
  const startGeneration = useRef(0);
  const startInProgress = useRef(false);
  const mounted = useRef(true);

  const start = useCallback(async () => {
    if (engineRef.current || startInProgress.current) return;
    startInProgress.current = true;
    const generation = startGeneration.current;
    setStarting(true);
    setStartError(null);
    const prefs = s.settings.stream.value;
    const a = s.settings.app.value;
    const assistant = a.aiEnabled && !prefs.lowEndMode ? new AiAssistant(parseZones(a.aiZones), a.aiMinConfidence) : null;
    if (assistant) assistant.enabled = true;
    const e = new BroadcastEngine(lm.composer, prefs, s.repo, assistant, lm.matchId);
    try {
      await e.startCamera();
      await loadImages(s, lm, e);
      if (generation !== startGeneration.current) { await e.release(); assistant?.release(); return; }
      engineRef.current = e; aiRef.current = assistant;
      setEngine(e); setAi(assistant);
    } catch (err) {
      if (generation === startGeneration.current) setStartError(`${t('perm_title')}: ${cameraError(err)}${(err as Error)?.name === 'NotAllowedError' ? `. ${wt(t, 'perm_denied_hint')}` : ''}`);
      await e.release(); assistant?.release();
    } finally { startInProgress.current = false; if (mounted.current) setStarting(false); }
  }, [lm, s, t]);

  // Ask for access as soon as the studio opens, and start by itself when the user allows it later in the site settings.
  const autoAsked = useRef(false);
  useEffect(() => {
    let alive = true;
    let status: PermissionStatus | null = null;
    const onChange = () => { if (alive && status?.state === 'granted') void start(); };
    (async () => {
      try {
        const c = await navigator.permissions.query({ name: 'camera' as PermissionName });
        if (!alive) return;
        status = c;
        c.addEventListener('change', onChange);
        // Ask only once per visit: Chrome blocks sites whose prompt is dismissed repeatedly.
        if (c.state === 'granted' || (c.state === 'prompt' && !autoAsked.current)) { autoAsked.current = true; void start(); }
      } catch { /* Permissions API unavailable: wait for the button */ }
    })();
    return () => { alive = false; status?.removeEventListener('change', onChange); };
  }, [start]);

  // Release the camera when leaving the studio.
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; startGeneration.current++; void engineRef.current?.release(); aiRef.current?.release(); engineRef.current = null; aiRef.current = null; };
  }, []);

  // Mark scoring highlights for clip cutting.
  useEffect(() => {
    if (!engine) return;
    return lm.state.subscribe((st) => { const h = st.lastHighlights[0]; if (h) engine.markHighlight(h.type); });
  }, [engine, lm]);

  // Warn before closing the tab while live (closing the tab ends the broadcast).
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => { if (engineRef.current?.isLive) { e.preventDefault(); e.returnValue = ''; } };
    addEventListener('beforeunload', onUnload);
    return () => removeEventListener('beforeunload', onUnload);
  }, []);

  if (!engine) {
    return (
      <ScreenScaffold title={t('broadcast_studio')}>
        <h2 className="pt-4 text-[20px] font-semibold">{t('perm_title')}</h2>
        <p className="pt-2 text-muted">{t('perm_camera')}</p>
        <p className="pt-2 text-muted">{t('perm_mic')}</p>
        <p className="pt-2 text-muted">{wt(t, 'perm_web_foreground')}</p>
        <p className="pt-2 text-muted">{wt(t, 'perm_overlay_hint')}</p>
        {!window.isSecureContext && <p className="pt-2 text-wicket">{wt(t, 'needs_https')}</p>}
        {startError && <p className="pt-3 text-wicket" role="alert">{startError}</p>}
        <button className="btn mt-4" onClick={() => void start()} disabled={starting}>{starting ? '…' : t('allow')}</button>
        {toast}
      </ScreenScaffold>
    );
  }
  return (
    <StudioLive lm={lm} engine={engine} ai={ai} haptics={appPrefs.haptics} toast={toast} showToast={showToast}
      onLeave={async () => { await engine.release(); ai?.release(); engineRef.current = null; aiRef.current = null; setEngine(null); nav.back(); }} />
  );
}

/** Team logos and player photos used by the graphics. */
async function loadImages(s: Services, lm: LiveMatch, e: BroadcastEngine) {
  const cfg = lm.engine.config;
  for (const team of [cfg.teamA, cfg.teamB]) {
    const blob = await s.repo.image(team.logoPath);
    if (blob) { try { e.images.set(`team:${team.id}`, await createImageBitmap(blob)); } catch { /* broken image */ } }
  }
  for (const p of [...cfg.teamA.players, ...cfg.teamB.players]) {
    const blob = await s.repo.image(`photo:${p.id}`);
    if (blob) { try { e.images.set(`player:${p.id}`, await createImageBitmap(blob)); } catch { /* broken image */ } }
  }
}

type StudioDialog = 'readiness' | 'stop' | 'pair' | 'graphics' | 'clips' | 'leave';

function StudioLive({ lm, engine, ai, haptics, toast, showToast, onLeave }: {
  lm: LiveMatch; engine: BroadcastEngine; ai: AiAssistant | null; haptics: boolean; toast: ReactNode; showToast: (m: string) => void; onLeave: () => Promise<void>;
}) {
  const t = useT();
  const nav = useNav();
  const s = useServices();
  const status = useObservable(engine.status);
  const state = useObservable(lm.state);
  const streamPrefs = useObservable(s.settings.stream);
  const suggestion = useObservable(ai?.pending ?? NO_SUGGESTION);
  const isLive = status.streamState === 'LIVE' || status.streamState === 'CONNECTING' || status.streamState === 'RECONNECTING';
  const [dialog, setDialog] = useState<StudioDialog | null>(null);
  const [showScoring, setShowScoring] = useState(true);
  const [muted, setMuted] = useState(false);
  const [replayRoom, setReplayRoom] = useState(false);
  useBallMarks(lm, engine);
  const [torch, setTorch] = useState(false);
  // Facebook accepts the video before anyone can see it: the operator still has to publish it in Live Producer.
  const toFacebook = /(^|\.)facebook\.com(:|\/|$)/i.test(streamPrefs.serverUrl.replace(/^rtmps?:\/\//i, ''));
  const [fbNotice, setFbNotice] = useState<'publish' | 'saved' | null>(null);
  const wasLive = useRef(false);
  useEffect(() => {
    if (status.streamState === 'LIVE' && !wasLive.current) { wasLive.current = true; if (toFacebook) setFbNotice('publish'); }
    else if (status.streamState === 'STOPPED' && wasLive.current) { wasLive.current = false; if (toFacebook) setFbNotice('saved'); }
  }, [status.streamState, toFacebook]);
  const [replayMsg, setReplayMsg] = useState<string | null>(null);
  useEffect(() => { if (!replayMsg) return; const tm = setTimeout(() => setReplayMsg(null), 3500); return () => clearTimeout(tm); }, [replayMsg]);
  const playReplay = (seconds: number, speed: number) => { if (!engine.startReplay(seconds, speed)) setReplayMsg(wt(t, 'replay_not_ready')); };
  const previewRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const editBalls = useCallback(() => nav.navigate(`${Routes.MATCH}/${lm.matchId}`), [nav, lm.matchId]);
  const sourceRef = useRef<HTMLVideoElement>(null);
  const [sourceVisible, setSourceVisible] = useState(false);
  useEffect(() => {
    const video = sourceRef.current;
    if (!video || !sourceVisible) return;
    video.srcObject = engine.cameraStream;
    void video.play().catch(() => {});
    return () => { video.pause(); video.srcObject = null; };
  }, [engine, sourceVisible]);

  // The preview is the output canvas itself: exactly what viewers get.
  useEffect(() => {
    const el = previewRef.current;
    if (!el) return;
    const c = engine.canvas;
    c.className = 'block h-full w-full object-contain';
    el.appendChild(c);
    return () => { if (c.parentElement === el) el.removeChild(c); };
  }, [engine]);

  const leave = () => { if (isLive || status.recording) setDialog('leave'); else void onLeave(); };
  const fullscreen = async () => {
    try {
      if (document.fullscreenElement) { await document.exitFullscreen(); return; }
      await wrapRef.current?.requestFullscreen();
      const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
      await o.lock?.(streamPrefs.orientation === 'LANDSCAPE' ? 'landscape' : 'portrait').catch(() => undefined);
    } catch { /* not supported */ }
  };
  const landscapeOut = engine.outputWidth >= engine.outputHeight;
  const banner = (status.streamState === 'RECONNECTING' || status.streamState === 'FAILED') && status.streamMessage ? status.streamMessage : status.error ?? status.recordingWarning;

  const preview = (
    <div className="relative overflow-hidden rounded bg-black" style={{ aspectRatio: `${engine.outputWidth} / ${engine.outputHeight}` }}
      onClick={(e) => { if (!status.focusSupported) return; const r = e.currentTarget.getBoundingClientRect(); void engine.focusAt((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height); }}>
      <div ref={previewRef} className="absolute inset-0" />
      <StatusStrip status={status} muted={muted} />
      {status.health && isHot(status.health) && (
        <div className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded bg-wicket p-2 text-[13px] text-white">{isCritical(status.health) ? t('too_hot_critical') : t('too_hot')}</div>
      )}
      {banner && <div className="absolute left-1/2 top-10 max-w-[90%] -translate-x-1/2 rounded bg-wicket/85 p-2 text-center text-[13px] text-white" role="alert">{banner}</div>}
    </div>
  );

  const controls = (
    <div className="w-full">
      {fbNotice && (
        <div className="mb-3 rounded-md bg-signal/15 p-3" role="alert">
          {fbNotice === 'publish' && <div className="font-bold">{wt(t, 'fb_publish_title')}</div>}
          <p className="text-[14px]">{wt(t, fbNotice === 'publish' ? 'fb_publish_text' : 'fb_saved_note')}</p>
          <button className="btn btn-outline mt-2" onClick={() => setFbNotice(null)}>{fbNotice === 'publish' ? wt(t, 'fb_publish_done') : t('close')}</button>
        </div>
      )}
      <div className="cue-bank mb-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="label-small !mt-0">{t('graphics')}</span>
          <button className="btn btn-outline" aria-pressed={lm.composer.settings.showScorebar} onClick={() => {
            const next = { ...lm.composer.settings, showScorebar: !lm.composer.settings.showScorebar };
            lm.composer.settings = next;
            s.settings.updateGraphics(next);
          }}>{t('show_scorebar')}</button>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-signal" onClick={() => { const d = lm.composer.broadcastData; if (d) lm.composer.playCards(scorecardCues(d), performance.now(), true); }}>{wt(t, 'full_scorecard')}</button>
          <button className="btn btn-outline" onClick={() => lm.composer.hideCard(performance.now())}>{wt(t, 'stop_scorecard')}</button>
          {(['FOUR', 'SIX', 'WICKET'] as const).map((type) => <button key={type} className="btn btn-outline" onClick={() => lm.composer.trigger(type)}>{type}</button>)}
          <button className="btn btn-outline" onClick={() => lm.composer.showCard('BATTER_CARD', performance.now(), 8000)}>{t('batter')}</button>
          <button className="btn btn-outline" onClick={() => lm.composer.showCard('BOWLER_CARD', performance.now(), 8000)}>{t('bowler')}</button>
          <button className="btn btn-outline" onClick={() => { lm.composer.hideCard(performance.now()); lm.composer.clearAnimations(); }}>{t('hide')}</button>
          {status.replaying
            ? <button className="btn btn-signal" onClick={() => engine.stopReplay()}>{wt(t, 'replay_stop')}</button>
            : <>
              <button className="btn btn-outline" disabled={!status.cameraOn} onClick={() => playReplay(8, 1)}>{wt(t, 'replay')}</button>
              <button className="btn btn-outline" disabled={!status.cameraOn} onClick={() => playReplay(6, 0.5)}>{wt(t, 'replay_slow')}</button>
            </>}
          {engine.archive.supported && <button className={`btn ${replayRoom ? 'btn-signal' : 'btn-outline'}`} aria-pressed={replayRoom} onClick={() => setReplayRoom(!replayRoom)}>{wt(t, 'replay_room')}</button>}
        </div>
        {replayMsg && <p className="mt-2 text-signal" role="status">{replayMsg}</p>}
      </div>
      {replayRoom && <ReplayRoom lm={lm} engine={engine} />}
      <div className="scroll-x flex items-center gap-1.5 py-1 md:flex-wrap">
        {!isLive && !status.recording
          ? <button className="btn btn-live !font-bold" onClick={() => setDialog('readiness')}>{t('go_live')}</button>
          : <button className="btn btn-outline" onClick={() => setDialog('stop')}>{t('stop_broadcast')}</button>}
        <button className="btn btn-outline" onClick={() => { setMuted(!muted); engine.setMuted(!muted); }}>{muted ? t('unmute') : t('mute')}</button>
        {status.torchAvailable && <button className="btn btn-outline" onClick={() => { setTorch(!torch); void engine.setTorch(!torch); }}>{torch ? t('torch_off') : t('torch_on')}</button>}
        <button className="btn btn-outline" onClick={() => setDialog('graphics')}>{t('graphics')}</button>
        <button className="btn btn-outline" aria-pressed={sourceVisible} onClick={() => setSourceVisible(!sourceVisible)}>{t('camera_preview')}</button>
        <button className="btn btn-outline" onClick={() => setDialog('pair')}>{t('pair_scorer')}</button>
        <button className="btn btn-outline" onClick={() => setShowScoring(!showScoring)}>{showScoring ? t('hide_scoring') : t('show_scoring')}</button>
        <button className="btn btn-outline" onClick={() => setDialog('clips')}>{t('clips')}</button>
        <button className="btn btn-outline" onClick={() => downloadBlob(new Blob([JSON.stringify(engine.diagnostics(), null, 2)], { type: 'application/json' }), 'pocket-cricket-diagnostics.json')}>{t('download_diagnostics')}</button>
        <button className="btn btn-outline" onClick={() => void fullscreen()}>{wt(t, 'fullscreen')}</button>
        <button className="btn btn-text" disabled={isLive || status.recording} title={isLive ? wt(t, 'settings_locked_live') : undefined}
          onClick={async () => { await onLeaveForSettings(); }}>{t('settings')}</button>
      </div>
      {status.maxZoom > status.minZoom && (
        <label className="flex items-center gap-2">
          <span className="w-16 text-muted">{t('zoom')}</span>
          <input type="range" className="flex-1 accent-[var(--color-pitch)]" min={status.minZoom} max={Math.min(status.maxZoom, 10)} step={0.1} value={status.zoomRatio} onChange={(e) => void engine.setZoom(Number(e.target.value))} />
          <span className="num w-12">{status.zoomRatio.toFixed(1)}x</span>
        </label>
      )}
      {status.exposure && status.exposure.max > status.exposure.min && (
        <label className="flex items-center gap-2">
          <span className="w-16 text-muted">{t('exposure')}</span>
          <input type="range" className="flex-1 accent-[var(--color-pitch)]" min={status.exposure.min} max={status.exposure.max} step={status.exposure.step || 0.1} value={status.exposure.value} onChange={(e) => void engine.setExposure(Number(e.target.value))} />
        </label>
      )}
      {suggestion && ai && <SuggestionPanel lm={lm} ai={ai} sug={suggestion} />}
      {showScoring && (
        <StudioScoring lm={lm} haptics={haptics} onEditBalls={editBalls} />
      )}
    </div>
  );

  // Stream settings apply to the camera at start, so the studio closes the camera first.
  async function onLeaveForSettings() {
    await engine.release();
    nav.navigate(Routes.STREAM_SETTINGS, { replace: true });
  }

  return (
    <div ref={wrapRef} className="production-console min-h-full bg-ink safe-top safe-bottom">
      <div className="flex h-12 items-center gap-1 px-2">
        <button className="btn btn-text h-10 w-10 !p-0 text-text" onClick={leave} aria-label={t('back')}>
          <svg width="22" height="22" viewBox="0 0 24 24" className="rtl:-scale-x-100" aria-hidden><path fill="currentColor" d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z" /></svg>
        </button>
        <h1 className="min-w-0 flex-1 truncate font-semibold">{state.config.title}</h1>
      </div>
      <div className={`mx-auto grid max-w-[1600px] gap-2 px-2 pb-4 ${landscapeOut ? 'lg:grid-cols-[1.5fr_1fr]' : 'md:grid-cols-[minmax(0,420px)_1fr]'}`}>
        <div className={landscapeOut ? 'min-w-0' : 'mx-auto w-full max-w-[420px]'}>
          <div className="monitor-label"><span>PROGRAM</span><span>{engine.outputWidth} × {engine.outputHeight}</span></div>
          {preview}
          {sourceVisible && <div className="mt-3">
            <div className="monitor-label"><span>CAMERA</span></div>
            <video ref={sourceRef} muted playsInline className="block max-h-64 w-full bg-black object-contain" />
          </div>}
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <ScoreHeader state={state} />
          {controls}
        </div>
      </div>
      {dialog === 'readiness' && <ReadinessDialog onDismiss={() => setDialog(null)} onGo={async (record, stream) => {
        setDialog(null);
        const key = await s.secure.get(SecureStore.STREAM_KEY);
        const access = await s.secure.get(SecureStore.GATEWAY_ACCESS_CODE);
        const prefs = s.settings.stream.value;
        try {
          await engine.goLive(stream ? { gateway: s.gateway(), serverUrl: prefs.serverUrl, streamKey: key ?? '', accessCode: access } : null, record);
        } catch (e) { showToast((e as Error).message); }
      }} />}
      {dialog === 'stop' && <ConfirmDialog title={t('stop_broadcast')} text={t('stop_broadcast_text')} confirm={t('stop_broadcast')} destructive onConfirm={() => void engine.stopLive()} onDismiss={() => setDialog(null)} />}
      {dialog === 'leave' && <ConfirmDialog title={t('leave_studio')} text={t('leave_studio_text')} confirm={t('stop_and_leave')} destructive onConfirm={() => void onLeave()} onDismiss={() => setDialog(null)} />}
      {dialog === 'pair' && <PairDialog onDismiss={() => setDialog(null)} />}
      {dialog === 'graphics' && <GraphicsControlDialog lm={lm} onDismiss={() => setDialog(null)} />}
      {dialog === 'clips' && <ClipsDialog engine={engine} ai={ai} onDismiss={() => setDialog(null)} />}
      {toast}
    </div>
  );
}

const StudioScoring = memo(function StudioScoring({ lm, haptics, onEditBalls }: { lm: LiveMatch; haptics: boolean; onEditBalls: () => void }) {
  const state = useObservable(lm.state);
  return <ScorePad state={state} compact haptics={haptics}
    submit={(event) => { const result = lm.submit(event); return result.kind === 'Rejected' ? result.reason : null; }}
    validate={(event) => lm.engine.wouldAccept(event)} undo={() => lm.undo()}
    lastEventLabel={describeForUndo(state, lm.engine.lastUserEvent())} onEditBalls={onEditBalls} />;
});

function StatusStrip({ status, muted }: { status: EngineStatus; muted: boolean }) {
  const t = useT();
  const now = useNow(1000);
  const [label, color] = status.streamState === 'LIVE' ? [t('state_live'), Pc.Live]
    : status.streamState === 'CONNECTING' ? [t('state_connecting'), Pc.Signal]
    : status.streamState === 'RECONNECTING' ? [t('state_reconnecting'), Pc.Signal]
    : status.streamState === 'FAILED' ? [t('state_failed'), Pc.Wicket]
    : [status.recording ? t('state_recording') : t('state_preview'), Pc.Muted];
  const sec = status.liveSinceMs > 0 ? Math.max(0, Math.floor((now - status.liveSinceMs) / 1000)) : 0;
  const h = status.health;
  const level = Math.max(0, Math.min(1, (status.audioDb + 60) / 60));
  return (
    <div className="absolute start-1.5 top-1.5 flex max-w-[calc(100%-12px)] flex-wrap items-center gap-2 rounded bg-black/55 px-2 py-1 text-[12px] text-white" dir="ltr">
      <StatusDot color={color} pulse={status.streamState === 'LIVE'} />
      <span className="text-[13px] font-bold">{label}</span>
      {status.liveSinceMs > 0 && <span className="num text-[13px]">{Math.floor(sec / 3600)}:{String(Math.floor(sec / 60) % 60).padStart(2, '0')}:{String(sec % 60).padStart(2, '0')}</span>}
      <span className="num">{status.bitrateKbps}/{status.targetKbps} kbps</span>
      <span className="num">{status.fps.toFixed(0)} fps</span>
      {status.droppedFrames > 0 && <span className="text-signal">{t('dropped')} {status.droppedFrames}</span>}
      {status.uplinkBacklogKb > 256 && <span className="text-signal">↑{status.uplinkBacklogKb} KB</span>}
      {h && h.batteryPercent >= 0 && <span style={{ color: h.batteryPercent < 20 && !h.charging ? Pc.Wicket : undefined }}>{h.batteryPercent}%{h.charging ? '⚡' : ''}</span>}
      {h && !h.online && <span className="text-wicket">{t('offline')}</span>}
      {!status.hasAudio && <span className="text-signal">{wt(t, 'no_mic')}</span>}
      <span className="relative inline-block h-2 w-[52px] overflow-hidden rounded-sm bg-neutral-700" aria-label="audio level">
        <span className="absolute inset-y-0 left-0 rounded-sm" style={{ width: `${muted ? 0 : level * 100}%`, background: level > 0.9 ? Pc.Wicket : Pc.Pitch }} />
      </span>
    </div>
  );
}

function SuggestionPanel({ lm, ai, sug }: { lm: LiveMatch; ai: AiAssistant; sug: Suggestion }) {
  const t = useT();
  const [playing, setPlaying] = useState(false);
  const confirm = (runs: 4 | 6) => {
    const r = lm.submit(Ev.ball(MatchEngine.newId(), Date.now(), Ball.runs(runs)));
    if (r.kind === 'Rejected') lm.notify(r.reason);
    ai.decide(sug, runs === 4 ? 'FOUR' : 'SIX');
  };
  return (
    <div className="my-1.5 rounded-md bg-signal/15 p-2.5" role="alert">
      <div className="font-bold">{t('ai_possible_boundary', Math.trunc(sug.confidence * 100))}</div>
      <div className="text-[13px] text-muted">{sug.aerial ? t('ai_aerial_hint') : t('ai_ground_hint')}</div>
      <div className="flex flex-wrap gap-1.5 pt-1.5">
        <button className="btn !bg-four !text-black" onClick={() => confirm(4)}>{t('confirm_four')}</button>
        <button className="btn !bg-six !text-black" onClick={() => confirm(6)}>{t('confirm_six')}</button>
        <button className="btn btn-outline" onClick={() => ai.decide(sug, 'REJECTED')}>{t('reject')}</button>
      </div>
      {!playing ? <button className="btn btn-text mt-1 !px-0" onClick={() => setPlaying(true)}>{t('review_clip')}</button> : <ClipFlipbook ai={ai} timestamp={sug.timestampMs} />}
    </div>
  );
}

function ClipFlipbook({ ai, timestamp }: { ai: AiAssistant; timestamp: number }) {
  const t = useT();
  const ref = useRef<HTMLCanvasElement>(null);
  const [frames] = useState(() => ai.clips.around(timestamp));
  useEffect(() => {
    if (!frames.length) return;
    let i = 0;
    const tm = setInterval(() => {
      const c = ref.current;
      if (!c) return;
      c.getContext('2d')!.putImageData(lumaToImageData(frames[i % frames.length]), 0, 0);
      i++;
    }, 66);
    return () => clearInterval(tm);
  }, [frames]);
  if (!frames.length) return <p className="text-muted">{t('no_clip')}</p>;
  return <canvas ref={ref} width={frames[0].width} height={frames[0].height} className="mt-1 aspect-video w-full rounded [image-rendering:pixelated]" />;
}

function readinessLabel(t: T, key: string): string {
  const m: Record<string, StringKey> = {
    camera: 'chk_camera', microphone: 'chk_mic', internet: 'chk_internet', upload: 'chk_upload', storage: 'chk_storage', battery: 'chk_battery',
    temperature: 'chk_temperature', encoder: 'chk_encoder', destination: 'chk_destination',
  };
  return m[key] ? t(m[key]) : key === 'gateway' ? wt(t, 'chk_gateway') : key;
}

function ReadinessDialog({ onDismiss, onGo }: { onDismiss: () => void; onGo: (record: boolean, stream: boolean) => void }) {
  const t = useT();
  const s = useServices();
  const prefs = useObservable(s.settings.stream);
  const [items, setItems] = useState<ReadinessItem[] | null>(null);
  const [record, setRecord] = useState(prefs.recordLocally);
  const [stream, setStream] = useState(true);
  const [testing, setTesting] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      const key = await s.secure.get(SecureStore.STREAM_KEY);
      const r = await runReadiness(prefs, key, s.gateway(), { measureUpload: true });
      if (alive) setItems(r);
    })();
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const blocking = items?.some((it) => it.level === 'FAIL' && (stream || !['internet', 'destination', 'upload', 'gateway'].includes(it.key))) === true;
  return (
    <Dialog title={t('readiness_check')} onDismiss={onDismiss} actions={<>
      <button className="btn btn-text" onClick={onDismiss}>{t('cancel')}</button>
      <button className={`btn ${stream ? 'btn-live' : ''}`} disabled={items == null || blocking || (!stream && !record)} onClick={() => onGo(record, stream)}>{stream ? t('go_live') : t('start_recording')}</button>
    </>}>
      <div className="max-h-[56dvh] overflow-y-auto">
        {items == null && <p className="text-muted">{t('testing')}</p>}
        {items?.map((it) => (
          <div key={it.key} className="flex items-start gap-2 py-1">
            <span className="mt-1.5"><StatusDot color={it.level === 'OK' ? Pc.Pitch : it.level === 'WARN' ? Pc.Signal : Pc.Wicket} /></span>
            <div><div className="font-semibold">{readinessLabel(t, it.key)}</div><div className="text-[13px] text-muted">{it.detail}</div></div>
          </div>
        ))}
        <SwitchRow label={t('stream_to_facebook')} value={stream} onChange={setStream} />
        <SwitchRow label={t('record_on_phone')} value={record} onChange={setRecord} />
        <button className="btn btn-outline" disabled={!stream} onClick={async () => {
          setTesting(t('testing'));
          const key = (await s.secure.get(SecureStore.STREAM_KEY)) ?? '';
          const r = await probeDestination(s.gateway(), prefs.serverUrl, key, await s.secure.get(SecureStore.GATEWAY_ACCESS_CODE));
          setTesting(r.ok ? t('test_ok', r.ms ?? 0) : r.message);
        }}>{t('test_connection')}</button>
        {testing && <p className="pt-1 text-[13px] text-signal" role="status">{testing}</p>}
      </div>
    </Dialog>
  );
}

function PairDialog({ onDismiss }: { onDismiss: () => void }) {
  const t = useT();
  const s = useServices();
  const [host, setHost] = useState(s.pairingHost);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { s.startPairing().then(setHost, (e) => setErr((e as Error).message)); }, [s]);
  const st = useObservable(host?.status ?? NO_HOST);
  const [qr, setQr] = useState<string | null>(null);
  const now = useNow(1000);
  const [renewals, setRenewals] = useState(0);
  const payload = host && st.running ? host.qrPayload() : null;
  useEffect(() => {
    if (payload) QRCode.toDataURL(payload, { errorCorrectionLevel: 'M', margin: 2, width: 600 }).then(setQr, () => setQr(null));
  }, [payload, renewals]);
  const expired = host ? now > host.expiresAt : false;
  return (
    <Dialog title={t('pair_scorer')} onDismiss={onDismiss} actions={<>
      <button className="btn btn-text !text-wicket" onClick={() => host?.disconnectAll()}>{t('disconnect_all')}</button>
      <button className="btn btn-text" onClick={onDismiss}>{t('close')}</button>
    </>}>
      <div className="flex flex-col items-center text-center">
        <p className="text-muted">{wt(t, 'pair_instructions_web')}</p>
        {err && <p className="py-2 text-wicket">{err}</p>}
        {st.running && !st.online && <p className="py-2 text-signal">{st.lastError ?? wt(t, 'pair_connecting_gateway')}</p>}
        {qr && !expired && <img src={qr} alt="QR" className="my-2 h-60 w-60 rounded bg-white p-1" />}
        {expired && <button className="btn my-3" onClick={async () => { await host?.renewCode(); setRenewals(renewals + 1); }}>{wt(t, 'pair_new_code')}</button>}
        {host && st.running && !expired && <p className="num text-[16px]" dir="ltr">{wt(t, 'pair_manual_web', host.roomId, host.manualCode)}</p>}
        <p className="text-[12px] text-muted">{t('pair_expiry_note')}</p>
        <SectionLabel>{t('connected_devices')}</SectionLabel>
        {st.devices.length === 0 ? <p className="text-muted">—</p> : st.devices.map((d) => <p key={d.id}>{d.name}</p>)}
        {st.lastError && st.online && <p className="text-[12px] text-signal">{st.lastError}</p>}
        {host && <button className="btn btn-text mt-2 !text-[13px]" onClick={async () => { await host.forgetDevices(); setRenewals(renewals + 1); }}>{wt(t, 'pair_forget')}</button>}
      </div>
    </Dialog>
  );
}

export function cardLabel(t: T, c: CardType): string {
  const m: Record<CardType, StringKey> = {
    INNINGS_ANALYSIS: 'card_innings_analysis', BATTING_SCORECARD: 'card_batting_scorecard', BOWLING_SCORECARD: 'card_bowling_scorecard', MATCH_SUMMARY: 'card_match_summary',
    INFORMATION: 'card_information',
    STANDINGS: 'card_standings', HEAD_TO_HEAD: 'card_head_to_head',
    TARGET: 'card_target', TIMEOUT: 'card_timeout', INNINGS_START: 'card_innings_start', BATTING_COMPARISON: 'card_batting_comparison', BOWLING_COMPARISON: 'card_bowling_analysis',
    MATCH_INTRO: 'card_match_intro', TOURNAMENT_TITLE: 'card_tournament', TOSS: 'card_toss', PLAYING_XI_A: 'card_xi_a', PLAYING_XI_B: 'card_xi_b',
    BATTER_CARD: 'card_batter', BOWLER_CARD: 'card_bowler', PARTNERSHIP: 'card_partnership', FALL_OF_WICKETS: 'card_fow', LAST_WICKET: 'card_last_wicket',
    INNINGS_BREAK: 'card_innings_break', MATCH_RESULT: 'card_result', PLAYER_OF_MATCH: 'card_pom', PLAYER_STATS: 'card_player_stats', OFFICIALS: 'card_officials',
  };
  return t(m[c]);
}

function GraphicsControlDialog({ lm, onDismiss }: { lm: LiveMatch; onDismiss: () => void }) {
  const t = useT();
  const c = lm.composer;
  const [scorebar, setScorebar] = useState(c.settings.showScorebar);
  const [heading, setHeading] = useState('');
  const [body, setBody] = useState('');
  const now = () => performance.now();
  return (
    <Dialog title={t('graphics')} onDismiss={onDismiss} actions={<button className="btn btn-text" onClick={onDismiss}>{t('close')}</button>}>
      <div className="max-h-[60dvh] overflow-y-auto">
        <div className="mb-4 grid gap-2">
          <TextField label={t('lower_third_title')} value={heading} onChange={(v) => setHeading(v.slice(0, 60))} />
          <TextField label={t('lower_third_body')} value={body} onChange={(v) => setBody(v.slice(0, 160))} />
          <button className="btn btn-outline" disabled={!heading.trim()} onClick={() => c.showCard('INFORMATION', now(), 10000, JSON.stringify({ title: heading, body }))}>{t('card_information')}</button>
        </div>
        <SectionLabel className="!pt-0">{t('show_card')}</SectionLabel>
        <div className="grid grid-cols-2 gap-1.5">
          {cardsFor(lm.engine.config).filter((ct) => ct !== 'INFORMATION').map((ct) => (
            <button key={ct} className="btn btn-outline !min-h-9 !rounded-md !px-2 text-[12px]" onClick={() => {
              const st = lm.state.value;
              const arg = ct === 'PLAYER_STATS' ? st.current?.strikerId ?? null : ct === 'PLAYER_OF_MATCH' ? st.playerOfMatchId : null;
              c.showCard(ct, now(), null, arg);
            }}>{cardLabel(t, ct)}</button>
          ))}
        </div>
        <button className="btn mt-2 w-full" onClick={() => c.hideCard(now())}>{t('hide_card')}</button>
        <SectionLabel>{t('replay_animation')}</SectionLabel>
        <div className="flex gap-1.5">
          {(['FOUR', 'SIX', 'WICKET'] as HighlightType[]).map((h) => <button key={h} className="btn btn-outline flex-1" onClick={() => c.trigger(h, '', now())}>{h}</button>)}
        </div>
        <SwitchRow label={t('show_scorebar')} value={scorebar} onChange={(v) => { setScorebar(v); c.settings = { ...c.settings, showScorebar: v }; }} />
        <button className="btn btn-outline" onClick={() => c.clearAnimations()}>{t('stop_animations')}</button>
      </div>
    </Dialog>
  );
}

function ClipsDialog({ engine, ai, onDismiss }: { engine: BroadcastEngine; ai: AiAssistant | null; onDismiss: () => void }) {
  const t = useT();
  const { lang } = useI18n();
  const s = useServices();
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const marks = [...engine.highlightMarks];
  const segments = engine.recordedSegments;
  const history = useObservable(ai?.history ?? NO_HISTORY);
  const fmt = (ms: number) => new Date(ms).toLocaleTimeString(lang === 'ur' ? 'ur-PK' : undefined);
  return (
    <Dialog title={t('clips')} onDismiss={onDismiss} actions={<button className="btn btn-text" onClick={onDismiss}>{t('close')}</button>}>
      <div className="max-h-[60dvh] overflow-y-auto">
        <p className="text-[13px] text-muted">{t('clips_hint')}</p>
        <p className="pt-1 text-[13px] text-muted">{wt(t, 'clips_web_hint')}</p>
        {segments.length === 0 && <p className="py-2 text-signal">{t('no_recording_yet')}</p>}
        {marks.map((m, i) => ({ m, i })).reverse().map(({ m, i }) => {
          const seg = [...segments].reverse().find((x) => x.startedAt <= m.at && m.at <= x.endedAt + 4000);
          return (
            <div key={i} className="flex items-center gap-2 py-0.5">
              <span className="flex-1">{m.label} <span className="text-muted">{fmt(m.at)}</span></span>
              <button className="btn btn-text" disabled={!seg || !clipSupported() || busy != null} onClick={async () => {
                if (!seg) return;
                setBusy(i); setMessage(null);
                try {
                  const rec = await s.repo.recording(seg.id);
                  if (!rec) throw new Error(t('clip_failed'));
                  const startSec = (m.at - seg.startedAt) / 1000 - 8;
                  const mp4 = rec.mimeType.includes('mp4');
                  const clip = await cutClip(rec.blob, startSec, startSec + 12, mp4 ? 'video/mp4' : 'video/webm');
                  downloadBlob(clip, `clip_${m.label}_${Math.round(m.at / 1000)}.${mp4 ? 'mp4' : 'webm'}`);
                } catch (e) { setMessage((e as Error).message || t('clip_failed')); }
                setBusy(null);
              }}>{busy === i ? '…' : t('export_clip')}</button>
            </div>
          );
        })}
        {message && <p className="text-wicket">{message}</p>}
        <RecordingsList />
        {ai && <>
          <SectionLabel>{t('ai_review_history')}</SectionLabel>
          {history.length === 0 ? <p className="text-muted">—</p> : history.map((h, i) => ({ h, i })).reverse().map(({ h, i }) => (
            <p key={i} className="text-[13px]" dir="ltr">#{i + 1}  {Math.trunc(h.suggestion.confidence * 100)}%{h.suggestion.aerial ? ' ↑' : ''}  → {h.decision ?? t('ai_undecided')}</p>
          ))}
        </>}
      </div>
    </Dialog>
  );
}

/** Recordings saved on this device (download / delete). */
export function RecordingsList() {
  const t = useT();
  const s = useServices();
  const [list, setList] = useState<Awaited<ReturnType<Services['repo']['recordings']>>>([]);
  useEffect(() => {
    const load = () => { void s.repo.recordings().then(setList); };
    load();
    return s.repo.subscribe((c) => { if (c.has('recordings')) load(); });
  }, [s]);
  if (!list.length) return null;
  return (
    <>
      <SectionLabel>{wt(t, 'recordings')}</SectionLabel>
      {list.map((r) => (
        <div key={r.id} className="flex items-center gap-1 py-0.5 text-[13px]">
          <span className="min-w-0 flex-1 truncate" dir="ltr">{r.name} <span className="text-muted">{(r.size / 1048576).toFixed(1)} MB{r.clean ? ' · clean' : ''}</span></span>
          <button className="btn btn-text !min-h-8" onClick={async () => { const x = await s.repo.recording(r.id); if (x) downloadBlob(x.blob, x.name); }}>{wt(t, 'download')}</button>
          <button className="btn btn-text !min-h-8 !text-wicket" onClick={() => void s.repo.deleteRecording(r.id)}>{t('delete')}</button>
        </div>
      ))}
    </>
  );
}
