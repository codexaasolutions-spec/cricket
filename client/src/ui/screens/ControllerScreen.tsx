/* Port of ControllerScreen.kt: the second (scoring) phone. Pairs by QR scan, pairing link or room + code, then scores remotely. */
import { memo, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { useT } from '../../i18n';
import { wt } from '../../i18n/web';
import { useNav, Routes } from '../router';
import { useServices } from '../services';
import { useObservable, useWakeLock } from '../hooks';
import { Chip, Pc, ScoreHeader, ScreenScaffold, SectionLabel, StatusDot, TextField, useToast } from '../components/common';
import { ScorePad, describeForUndo } from '../components/ScorePad';
import { cardLabel } from './BroadcastStudioScreen';
import { ControllerSession } from '../../app/controllerSession';
import { SecureStore } from '../../data/secure';
import { PairingInfo, isValidRoom, type KeyKind } from '../../core/sync';
import { cardsFor } from '../../core/overlay';
import { uuid } from '../../core/util';

interface StoredController { deviceId: string; info?: { room: string; secret: string; keyKind: KeyKind; expiresAtMillis: number; sessionName: string } }

const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function loadStored(secure: SecureStore): Promise<StoredController> {
  try {
    const raw = await secure.get(SecureStore.CONTROLLER);
    const o = raw ? JSON.parse(raw) as StoredController : null;
    if (o && typeof o.deviceId === 'string') return o;
  } catch { /* fall through */ }
  return { deviceId: uuid() };
}

function deviceName(): string {
  const ua = navigator.userAgent;
  const m = /Android [^;]*; ([^)]+?)(?: Build|\))/.exec(ua);
  if (m) return m[1].trim().slice(0, 40);
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  return 'Scorer phone';
}

export function ControllerScreen() {
  const t = useT();
  const nav = useNav();
  const s = useServices();
  const [session, setSession] = useState<ControllerSession | null>(null);
  const [stored, setStored] = useState<StoredController | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const sessionRef = useRef<ControllerSession | null>(null);
  const connectGeneration = useRef(0);
  useWakeLock(true);

  const connect = async (info: PairingInfo, st: StoredController) => {
    const generation = ++connectGeneration.current;
    const next: StoredController = { deviceId: st.deviceId, info: { room: info.room, secret: toB64(info.secret), keyKind: info.keyKind, expiresAtMillis: info.expiresAtMillis, sessionName: info.sessionName } };
    await s.secure.put(SecureStore.CONTROLLER, JSON.stringify(next));
    if (generation !== connectGeneration.current) return;
    setStored(next);
    const journal = `scorer_outbox:${info.room}:${st.deviceId}`;
    const sess = new ControllerSession(info, s.gateway(), st.deviceId, deviceName(), {
      load: async () => { const value = await s.secure.get(journal); return value ? JSON.parse(value) : []; },
      save: async (commands) => s.secure.put(journal, commands.length ? JSON.stringify(commands) : null),
    });
    sessionRef.current?.stop(); sessionRef.current = sess;
    sess.start();
    setSession(sess);
  };

  // Load the device identity; handle a pairing link (?pair=1…#secret) or resume the last session after a refresh.
  useEffect(() => {
    let alive = true;
    (async () => {
      const st = await loadStored(s.secure);
      if (!alive) return;
      setStored(st);
      if (nav.loc.query.get('pair') === '1') {
        const href = location.href;
        // Remove the secret from the address bar and history.
        history.replaceState(history.state, '', Routes.CONTROLLER);
        try { await connect(PairingInfo.parse(href), st); } catch (e) { setLinkError((e as Error).message); }
        return;
      }
      if (st.info) {
        const i = st.info;
        try { await connect({ room: i.room, secret: fromB64(i.secret), keyKind: i.keyKind, expiresAtMillis: i.expiresAtMillis, sessionName: i.sessionName }, st); } catch { /* show connect panel */ }
      }
    })();
    return () => { alive = false; connectGeneration.current++; sessionRef.current?.stop(); sessionRef.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => session?.stop(), [session]);

  if (!stored) return <ScreenScaffold title={t('scorer_phone')}><p className="pt-6 text-muted">…</p></ScreenScaffold>;
  if (!session) return <ConnectPanel error={linkError} onConnect={(info) => void connect(info, stored)} />;
  return <ControllerLive session={session} onDisconnect={async () => {
    session.stop();
    await s.secure.put(SecureStore.CONTROLLER, JSON.stringify({ deviceId: stored.deviceId }));
    setStored({ deviceId: stored.deviceId });
    setSession(null);
  }} />;
}

function ControllerLive({ session, onDisconnect }: { session: ControllerSession; onDisconnect: () => void }) {
  const t = useT();
  const s = useServices();
  const conn = useObservable(session.connection);
  const state = useObservable(session.state);
  const pending = useObservable(session.pending);
  const latency = useObservable(session.latency);
  const diagnostics = useObservable(session.diagnostics);
  const haptics = useObservable(s.settings.app).haptics;
  const [toast, showToast] = useToast();
  useEffect(() => session.onMessage(showToast), [session, showToast]);
  const [label, color] = conn.state === 'CONNECTED' ? [t('connected'), Pc.Pitch]
    : conn.state === 'CONNECTING' ? [t('state_connecting'), Pc.Signal]
    : conn.state === 'DISCONNECTED' ? [t('reconnecting_link'), Pc.Signal]
    : conn.state === 'AUTH_FAILED' ? [t('pairing_failed'), Pc.Wicket]
    : [t('disconnected'), Pc.Muted];
  return (
    <ScreenScaffold title={t('scorer_phone')} actions={<button className="btn btn-text" onClick={onDisconnect}>{t('disconnect')}</button>}>
      <div className="my-1.5 flex items-center gap-2 rounded-md bg-surface p-2.5" role="status">
        <StatusDot color={color} />
        <span className="flex-1">{label}</span>
        {latency >= 0 && <span className="num text-muted">{latency} ms</span>}
        {pending > 0 && <span className="text-signal">{t('pending_n', pending)}</span>}
      </div>
      {diagnostics && <div className="mb-3 text-[12px] text-muted" role="status">
        {t('sync_version')}: {diagnostics.version < 0 ? '—' : diagnostics.version} · {t('sync_last')}: {diagnostics.lastSnapshotAt ? new Date(diagnostics.lastSnapshotAt).toLocaleTimeString() : '—'} · {t('sync_reconnects')}: {diagnostics.reconnects}
        {diagnostics.stale && <span className="ms-2 text-signal">{t('sync_stale')}</span>}
        {diagnostics.storageError && <p className="text-wicket" role="alert">{diagnostics.storageError}</p>}
      </div>}
      {conn.state === 'AUTH_FAILED' && conn.detail && <p className="text-wicket">{conn.detail}</p>}
      {conn.state === 'DISCONNECTED' && conn.detail && <p className="text-[13px] text-muted">{conn.detail}</p>}
      {!state ? <p className="p-4 text-muted">{t('waiting_for_match')}</p> : <>
        <ControllerScoring session={session} haptics={haptics} />
        <SectionLabel>{t('graphics')}</SectionLabel>
        <div className="scroll-x flex gap-1.5">
          {cardsFor(state.config).map((c) => <button key={c} className="btn btn-outline !min-h-9 shrink-0 !px-3 text-[13px]" onClick={() => session.showCard(c)}>{cardLabel(t, c)}</button>)}
        </div>
        <div className="flex gap-1.5 py-1.5">
          <button className="btn" onClick={() => session.hideCard()}>{t('hide_card')}</button>
          <button className="btn btn-outline" onClick={() => session.toggleScorebar()}>{t('toggle_scorebar')}</button>
        </div>
        <p className="text-[14px] text-muted">{t('controller_edit_note')}</p>
      </>}
      {toast}
    </ScreenScaffold>
  );
}

/** Network diagnostics must not repeatedly replay score validation for an unchanged match. */
const ControllerScoring = memo(function ControllerScoring({ session, haptics }: { session: ControllerSession; haptics: boolean }) {
  const state = useObservable(session.state);
  if (!state) return null;
  return <><ScoreHeader state={state} /><div className="h-2" />
    <ScorePad state={state} haptics={haptics} submit={(event) => session.submit(event)}
      validate={(event) => session.mirror?.wouldAccept(event) ?? null} undo={() => session.undo()}
      lastEventLabel={describeForUndo(state, session.mirror?.lastUserEvent() ?? null)} onEditBalls={() => undefined} />
  </>;
});

function ConnectPanel({ error: initialError, onConnect }: { error: string | null; onConnect: (info: PairingInfo) => void }) {
  const t = useT();
  const [mode, setMode] = useState<0 | 1>(0);
  const [room, setRoom] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(initialError);
  const [scanning, setScanning] = useState(false);
  const roomNorm = room.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const codeNorm = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return (
    <ScreenScaffold title={t('scorer_phone')}>
      <p className="py-2 text-muted">{t('controller_intro')}</p>
      <div className="flex gap-1.5">
        <Chip selected={mode === 0} onClick={() => setMode(0)}>{t('scan_qr')}</Chip>
        <Chip selected={mode === 1} onClick={() => { setMode(1); setScanning(false); }}>{t('enter_code')}</Chip>
      </div>
      {mode === 0 ? (
        scanning
          ? <QrScanner onResult={(text) => { try { onConnect(PairingInfo.parse(text)); } catch (e) { setError((e as Error).message); setScanning(false); } }}
              onError={(m) => { setError(m); setScanning(false); }} onCancel={() => setScanning(false)} />
          : <button className="btn mt-3" onClick={() => { setError(null); setScanning(true); }}>{t('allow_camera_scan')}</button>
      ) : (
        <div className="max-w-md pt-2">
          <TextField label={wt(t, 'room')} value={room} onChange={(v) => setRoom(v.toUpperCase().slice(0, 16))} dir="ltr" autoComplete="off" />
          <TextField label={t('pairing_code')} value={code} onChange={(v) => setCode(v.toUpperCase().slice(0, 14))} dir="ltr" autoComplete="off" />
          <button className="btn mt-2" disabled={!isValidRoom(roomNorm) || codeNorm.length < 10} onClick={() => onConnect(PairingInfo.forManualCode(roomNorm, codeNorm))}>{t('connect')}</button>
        </div>
      )}
      {error && <p className="pt-2 text-wicket" role="alert">{error}</p>}
      <p className="pt-3 text-[14px] text-muted">{wt(t, 'same_network_web')}</p>
    </ScreenScaffold>
  );
}

/** Rear camera + jsQR (BarcodeDetector when the browser has it). */
function QrScanner({ onResult, onError, onCancel }: { onResult: (text: string) => void; onError: (m: string) => void; onCancel: () => void }) {
  const t = useT();
  const videoRef = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let done = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    type Detector = { detect(src: CanvasImageSource): Promise<{ rawValue: string }[]> };
    const BD = (globalThis as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
    let detector: Detector | null = null;
    try { detector = BD ? new BD({ formats: ['qr_code'] }) : null; } catch { detector = null; }
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        const v = videoRef.current;
        if (!v) return;
        v.srcObject = stream;
        await v.play();
        const tick = async () => {
          if (done) return;
          if (v.videoWidth > 0) {
            let text: string | null = null;
            if (detector) {
              try { const r = await detector.detect(v); text = r[0]?.rawValue ?? null; } catch { detector = null; }
            } else {
              const scale = Math.min(1, 800 / v.videoWidth);
              canvas.width = Math.round(v.videoWidth * scale); canvas.height = Math.round(v.videoHeight * scale);
              ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
              const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
              text = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })?.data ?? null;
            }
            if (text) { done = true; stream?.getTracks().forEach((tr) => tr.stop()); onResult(text); return; }
          }
          timer = window.setTimeout(tick, 150);
        };
        void tick();
      } catch {
        onError(wt(t, 'scan_needs_camera'));
      }
    })();
    return () => { done = true; clearTimeout(timer); stream?.getTracks().forEach((tr) => tr.stop()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="pt-3">
      <video ref={videoRef} playsInline muted className="h-80 w-full max-w-md rounded bg-black object-cover" />
      <button className="btn btn-text mt-1" onClick={onCancel}>{wt(t, 'stop_scan')}</button>
    </div>
  );
}
