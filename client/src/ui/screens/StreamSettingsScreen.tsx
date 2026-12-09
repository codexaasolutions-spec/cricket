/* Port of StreamSettingsScreen.kt + web-only gateway / device settings. */
import { useEffect, useState } from 'react';
import { useT } from '../../i18n';
import { wt } from '../../i18n/web';
import { useServices } from '../services';
import { useObservable } from '../hooks';
import { Chip, ScreenScaffold, SectionLabel, Slider, SwitchRow, TextField } from '../components/common';
import { QUALITY_PRESETS, streamBitrate, streamFps, type QualityPreset } from '../../data/settings';
import { SecureStore } from '../../data/secure';
import { RtmpUrl } from '../../core/rtmp/url';
import { defaultGateway, gatewayHealth, probeDestination, verifyAccessCode } from '../../app/gateway';
import { pickRecorderMime } from '../../broadcast/health';

async function encoderSupports(w: number, h: number, fps: number, bitrate: number): Promise<boolean> {
  const mime = pickRecorderMime();
  if (!mime) return false;
  const mc = navigator.mediaCapabilities;
  if (!mc?.encodingInfo) return true;
  try {
    const contentType = mime.includes('mp4') ? 'video/mp4; codecs="avc1.42E01F"' : mime.includes('vp9') ? 'video/webm; codecs="vp9"' : 'video/webm; codecs="vp8"';
    const r = await mc.encodingInfo({ type: 'record', video: { contentType, width: w, height: h, framerate: fps, bitrate } });
    return r.supported;
  } catch { return true; }
}

export function StreamSettingsScreen() {
  const t = useT();
  const s = useServices();
  const prefs = useObservable(s.settings.stream);
  const [url, setUrl] = useState(prefs.serverUrl);
  const [key, setKey] = useState('');
  const [hasKey, setHasKey] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [gateway, setGateway] = useState(prefs.gatewayUrl);
  const [access, setAccess] = useState('');
  const [hasAccess, setHasAccess] = useState(false);
  const [gwMessage, setGwMessage] = useState<string | null>(null);
  const [supported, setSupported] = useState<Record<string, boolean>>({});
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const upd = s.settings.updateStream.bind(s.settings);

  useEffect(() => {
    void s.secure.has(SecureStore.STREAM_KEY).then(setHasKey);
    void s.secure.has(SecureStore.GATEWAY_ACCESS_CODE).then(setHasAccess);
  }, [s]);

  useEffect(() => {
    let alive = true;
    (async () => {
      const out: Record<string, boolean> = {};
      for (const p of QUALITY_PRESETS) {
        const [w, h] = prefs.orientation === 'LANDSCAPE' ? [p.width, p.height] : [p.height, p.width];
        out[p.id] = await encoderSupports(w, h, p.fps, p.bitrate);
      }
      if (alive) setSupported(out);
    })();
    return () => { alive = false; };
  }, [prefs.orientation]);

  useEffect(() => {
    const load = async () => {
      try {
        const d = await navigator.mediaDevices.enumerateDevices();
        setCameras(d.filter((x) => x.kind === 'videoinput' && x.deviceId));
        setMics(d.filter((x) => x.kind === 'audioinput' && x.deviceId && x.deviceId !== 'default' && x.deviceId !== 'communications'));
      } catch { /* no media devices */ }
    };
    void load();
    navigator.mediaDevices?.addEventListener?.('devicechange', load);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', load);
  }, []);

  const save = async () => {
    try { RtmpUrl.parse(url, key || (await s.secure.get(SecureStore.STREAM_KEY)) || ''); } catch (e) { setMessage((e as Error).message); return; }
    upd((p) => ({ ...p, serverUrl: url }));
    if (key) { await s.secure.put(SecureStore.STREAM_KEY, key); setKey(''); setHasKey(true); }
    setMessage(t('saved'));
  };
  const test = async () => {
    setTesting(true); setMessage(t('testing'));
    const k = key || (await s.secure.get(SecureStore.STREAM_KEY)) || '';
    try {
      RtmpUrl.parse(url, k);
      const r = await probeDestination(s.gateway(), url, k, access.trim() || (await s.secure.get(SecureStore.GATEWAY_ACCESS_CODE)));
      setMessage(r.ok ? t('test_ok', r.ms ?? 0) : r.message);
    } catch (e) { setMessage((e as Error).message); }
    setTesting(false);
  };
  const saveGateway = async () => {
    const g = gateway.trim().replace(/\/+$/, '');
    if (g && !/^https?:\/\/[^\s/]+/i.test(g)) { setGwMessage('http(s)://…'); return; }
    upd((p) => ({ ...p, gatewayUrl: g }));
    const base = g || defaultGateway();
    setGwMessage(t('testing'));
    try {
      const h = await gatewayHealth(base);
      if (!h.ok) { setGwMessage('Gateway not healthy'); return; }
      const info = `gateway ${h.version}${h.ffmpeg ? '' : ' · ffmpeg missing!'}`;
      const code = access.trim() || (await s.secure.get(SecureStore.GATEWAY_ACCESS_CODE));
      if (h.accessCode) {
        if (!code) { setGwMessage(`${info} · ${wt(t, 'gateway_code_needed')}`); return; }
        // Check the code with the gateway before saving it, so a wrong code is reported here, not at GO LIVE.
        const v = await verifyAccessCode(base, code);
        if (!v.ok) { setGwMessage(`${info} · ${v.message}`); return; }
      }
      if (access.trim()) { await s.secure.put(SecureStore.GATEWAY_ACCESS_CODE, access.trim()); setAccess(''); setHasAccess(true); }
      setGwMessage(`${t('saved')} · ${info}${h.accessCode ? ` · 🔒 ${wt(t, 'gateway_code_ok')}` : ''}`);
    } catch (e) { setGwMessage((e as Error).message); }
  };
  const presetLine = (p: QualityPreset) => `${p.width}x${p.height} • ${p.fps} fps • ${p.bitrate / 1000} kbps`;
  const bitrate = streamBitrate(prefs);
  const fps = streamFps(prefs);

  return (
    <ScreenScaffold title={t('broadcast_settings')}>
      <SectionLabel>{t('facebook_live')}</SectionLabel>
      <p className="text-[14px] text-muted">{t('fb_settings_intro')}</p>
      <a className="btn btn-outline my-1.5 inline-flex" href="https://www.facebook.com/live/producer" target="_blank" rel="noopener noreferrer">{t('open_live_producer')}</a>
      <TextField label={t('server_url')} value={url} onChange={(v) => setUrl(v.trim())} inputMode="url" dir="ltr" />
      <label className="field">
        <span>{t('stream_key')}</span>
        <div className="flex gap-1">
          <input className="input flex-1" dir="ltr" type={showKey ? 'text' : 'password'} value={key} onChange={(e) => setKey(e.target.value.trim())}
            placeholder={hasKey ? t('stream_key_saved') : ''} autoComplete="off" spellCheck={false} />
          <button type="button" className="btn btn-text" onClick={() => setShowKey(!showKey)}>{showKey ? t('hide') : t('show')}</button>
        </div>
        <span>{t('stream_key_secret_note')}</span>
      </label>
      {key && !RtmpUrl.looksLikeFacebookKey(key) && <p className="text-[14px] text-signal">{t('key_format_warning')}</p>}
      <div className="flex flex-wrap gap-2 py-1.5">
        <button className="btn" onClick={() => void save()}>{t('save')}</button>
        <button className="btn btn-outline" disabled={testing} onClick={() => void test()}>{t('test_connection')}</button>
        {hasKey && <button className="btn btn-text !text-wicket" onClick={async () => { await s.secure.put(SecureStore.STREAM_KEY, null); setHasKey(false); }}>{t('forget_key')}</button>}
      </div>
      {message && <p className="text-signal" role="status">{message}</p>}

      <SectionLabel>{wt(t, 'help_gateway')}</SectionLabel>
      <p className="text-[14px] text-muted">{wt(t, 'help_gateway_text')}</p>
      <TextField label={wt(t, 'gateway_url')} value={gateway} onChange={setGateway} placeholder={defaultGateway()} inputMode="url" dir="ltr" />
      <p className="text-[13px] text-muted">{wt(t, 'gateway_url_hint')}</p>
      <TextField label={wt(t, 'gateway_access_code')} value={access} onChange={setAccess} type="password" placeholder={hasAccess ? t('stream_key_saved') : ''} dir="ltr" />
      <p className="text-[13px] text-muted">{wt(t, 'gateway_access_hint')}</p>
      <div className="flex flex-wrap gap-2 py-1.5">
        <button className="btn" onClick={() => void saveGateway()}>{t('save')}</button>
        {hasAccess && <button className="btn btn-text !text-wicket" onClick={async () => { await s.secure.put(SecureStore.GATEWAY_ACCESS_CODE, null); setHasAccess(false); }}>{t('forget_key')}</button>}
      </div>
      {gwMessage && <p className="text-signal" role="status">{gwMessage}</p>}

      <SectionLabel>{t('video_quality')}</SectionLabel>
      <div role="radiogroup">
        {QUALITY_PRESETS.map((p) => {
          const ok = supported[p.id] !== false;
          return (
            <label key={p.id} className={`flex items-center gap-3 py-1.5 ${ok ? 'cursor-pointer' : 'opacity-50'}`}>
              <input type="radio" name="preset" className="h-5 w-5 accent-[var(--color-pitch)]" disabled={!ok} checked={prefs.preset === p.id}
                onChange={() => upd((x) => ({ ...x, preset: p.id, customBitrate: null, customFps: null }))} />
              <span>
                <span className="block">{p.label}{!ok ? `  (${t('not_supported_on_phone')})` : ''}</span>
                <span className="block text-[14px] text-muted">{presetLine(p)}</span>
              </span>
            </label>
          );
        })}
      </div>
      <Slider label={t('bitrate_value', bitrate / 1000)} display="" value={bitrate} min={300_000} max={6_000_000} step={100_000}
        onChange={(v) => upd((x) => ({ ...x, customBitrate: Math.trunc(v / 100_000) * 100_000 }))} />
      <div className="py-1">{t('fps_value', fps)}</div>
      <div className="flex flex-wrap gap-1.5">
        {[20, 24, 25, 30].map((f) => <Chip key={f} selected={fps === f} onClick={() => upd((x) => ({ ...x, customFps: f }))}>{f}</Chip>)}
      </div>
      <p className="pt-1.5 text-[14px] text-muted">{t('upload_hint')}</p>
      <SwitchRow label={t('adaptive_bitrate')} value={prefs.adaptiveBitrate} onChange={(v) => upd((x) => ({ ...x, adaptiveBitrate: v }))} />
      <SwitchRow label={t('low_end_mode')} value={prefs.lowEndMode} onChange={(v) => upd((x) => ({ ...x, lowEndMode: v }))} hint={t('low_end_hint')} />

      <SectionLabel>{t('camera')}</SectionLabel>
      <div className="flex flex-wrap gap-1.5">
        <Chip selected={prefs.orientation === 'LANDSCAPE'} onClick={() => upd((x) => ({ ...x, orientation: 'LANDSCAPE' }))}>{t('landscape')}</Chip>
        <Chip selected={prefs.orientation === 'PORTRAIT'} onClick={() => upd((x) => ({ ...x, orientation: 'PORTRAIT' }))}>{t('portrait')}</Chip>
      </div>
      <SwitchRow label={t('front_camera')} value={prefs.useFrontCamera} onChange={(v) => upd((x) => ({ ...x, useFrontCamera: v, cameraId: null }))} />
      {cameras.length > 1 && (
        <label className="field">
          <span>{wt(t, 'camera_device')}</span>
          <select className="input" value={prefs.cameraId ?? ''} onChange={(e) => upd((x) => ({ ...x, cameraId: e.target.value || null }))}>
            <option value="">{t('automatic')}</option>
            {cameras.map((c, i) => <option key={c.deviceId} value={c.deviceId}>{c.label || `${wt(t, 'camera_device')} ${i + 1}`}</option>)}
          </select>
        </label>
      )}
      <div className="flex flex-wrap items-center gap-1 py-1">
        <span className="flex-1">{t('rotation_fix')}</span>
        {[0, 90, 180, 270].map((r) => <Chip key={r} selected={prefs.extraRotation === r} onClick={() => upd((x) => ({ ...x, extraRotation: r }))}>{r}°</Chip>)}
      </div>
      <p className="text-[14px] text-muted">{t('rotation_fix_hint')}</p>

      <SectionLabel>{t('audio')}</SectionLabel>
      <SwitchRow label={t('stereo')} value={prefs.audioStereo} onChange={(v) => upd((x) => ({ ...x, audioStereo: v }))} />
      <div className="text-muted">{t('microphone')}</div>
      <div role="radiogroup">
        <label className="flex cursor-pointer items-center gap-3 py-1">
          <input type="radio" name="mic" className="h-5 w-5 accent-[var(--color-pitch)]" checked={prefs.preferredMicId == null} onChange={() => upd((x) => ({ ...x, preferredMicId: null }))} />
          {t('automatic')}
        </label>
        {mics.map((m, i) => (
          <label key={m.deviceId} className="flex cursor-pointer items-center gap-3 py-1">
            <input type="radio" name="mic" className="h-5 w-5 accent-[var(--color-pitch)]" checked={prefs.preferredMicId === m.deviceId} onChange={() => upd((x) => ({ ...x, preferredMicId: m.deviceId }))} />
            {m.label || `${wt(t, 'mic_device')} ${i + 1}`}
          </label>
        ))}
      </div>

      <SectionLabel>{t('recording')}</SectionLabel>
      <SwitchRow label={t('record_by_default')} value={prefs.recordLocally} onChange={(v) => upd((x) => ({ ...x, recordLocally: v }))} />
      <SwitchRow label={t('record_clean_feed')} value={prefs.recordCleanFeed} onChange={(v) => upd((x) => ({ ...x, recordCleanFeed: v }))} />
      <p className="pb-8 text-[14px] text-muted">{t('recording_hint')}</p>
    </ScreenScaffold>
  );
}
