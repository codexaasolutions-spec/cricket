/*
 * Device health + "Broadcast readiness check" (port of DeviceHealth.kt). Every item reflects a real
 * measurement the browser can make; where the web platform cannot measure something (battery
 * temperature, Android thermal status) the item says "unknown" instead of guessing.
 */
import { RtmpUrl } from '../core/rtmp/url';
import { streamBitrate, streamFps, streamHeight, streamWidth, type StreamPrefs } from '../data/settings';
import { gatewayHealth } from '../app/gateway';

export type PressureState = 'nominal' | 'fair' | 'serious' | 'critical' | null;

export interface HealthSnapshot {
  batteryPercent: number; // -1 unknown
  charging: boolean;
  /** Compute Pressure API state (Chromium); null when the browser cannot tell. */
  pressure: PressureState;
  /** Compositor could not keep the frame rate for several seconds. */
  overloaded: boolean;
  freeStorageMb: number; // -1 unknown
  online: boolean;
  connectionType: string | null;
  downlinkMbps: number | null;
}
export const isHot = (h: HealthSnapshot) => h.pressure === 'serious' || h.pressure === 'critical' || h.overloaded;
export const isCritical = (h: HealthSnapshot) => h.pressure === 'critical';

interface BatteryManagerLike { level: number; charging: boolean }
type NavExt = Navigator & { getBattery?: () => Promise<BatteryManagerLike>; connection?: { effectiveType?: string; type?: string; downlink?: number } };

let pressureState: PressureState = null;
let pressureStarted = false;
export function startPressureObserver() {
  if (pressureStarted) return;
  pressureStarted = true;
  const PO = (globalThis as unknown as { PressureObserver?: new (cb: (r: { state: PressureState }[]) => void) => { observe(s: string, o?: object): Promise<void> } }).PressureObserver;
  if (!PO) return;
  try { void new PO((records) => { pressureState = records[records.length - 1]?.state ?? null; }).observe('cpu', { sampleInterval: 2000 }).catch(() => undefined); } catch { /* unsupported */ }
}

export async function healthSnapshot(overloaded = false): Promise<HealthSnapshot> {
  const nav = navigator as NavExt;
  let batteryPercent = -1, charging = false;
  try { const b = await nav.getBattery?.(); if (b) { batteryPercent = Math.round(b.level * 100); charging = b.charging; } } catch { /* unsupported */ }
  let freeStorageMb = -1;
  try { const e = await navigator.storage?.estimate?.(); if (e?.quota != null) freeStorageMb = Math.floor(((e.quota ?? 0) - (e.usage ?? 0)) / (1024 * 1024)); } catch { /* unsupported */ }
  return {
    batteryPercent, charging, pressure: pressureState, overloaded, freeStorageMb, online: navigator.onLine,
    connectionType: nav.connection?.type ?? nav.connection?.effectiveType ?? null, downlinkMbps: nav.connection?.downlink ?? null,
  };
}

export type CheckLevel = 'OK' | 'WARN' | 'FAIL';
export interface ReadinessItem { key: string; level: CheckLevel; detail: string }

async function permission(name: 'camera' | 'microphone'): Promise<PermissionState | 'unknown'> {
  try { return (await navigator.permissions.query({ name: name as PermissionName })).state; } catch { return 'unknown'; }
}

/** Upload speed to the gateway, measured by sending ~1.5 MB (a real measurement, not an estimate). */
export async function measureUploadKbps(base: string): Promise<number> {
  const body = new Uint8Array(1_500_000);
  crypto.getRandomValues(body.subarray(0, 65536));
  const t0 = performance.now();
  const r = await fetch(new URL('/api/upload-test', base), { method: 'POST', body, cache: 'no-store' });
  if (!r.ok) throw new Error(`Gateway answered ${r.status}`);
  await r.json();
  const sec = Math.max(0.05, (performance.now() - t0) / 1000);
  return Math.round((body.length * 8) / 1000 / sec);
}

export function pickRecorderMime(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const m of ['video/webm;codecs=h264,opus', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4']) {
    try { if (MediaRecorder.isTypeSupported(m)) return m; } catch { /* ignore */ }
  }
  return null;
}

export async function runReadiness(prefs: StreamPrefs, streamKey: string | null, gateway: string, opts: { measureUpload: boolean }): Promise<ReadinessItem[]> {
  const h = await healthSnapshot();
  const items: ReadinessItem[] = [];
  const cam = await permission('camera');
  let cams = -1;
  try { cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').length; } catch { /* ignore */ }
  items.push({ key: 'camera', level: cam === 'denied' || cams === 0 ? 'FAIL' : 'OK', detail: cam === 'denied' ? 'Camera permission not granted' : cams === 0 ? 'No camera found' : cams > 0 ? `${cams} camera(s) available` : 'Camera available' });
  const mic = await permission('microphone');
  items.push({ key: 'microphone', level: mic === 'denied' ? 'FAIL' : 'OK', detail: mic === 'denied' ? 'Microphone permission not granted' : mic === 'granted' ? 'Microphone permission granted' : 'Microphone will be requested' });
  items.push({ key: 'internet', level: h.online ? 'OK' : 'FAIL', detail: h.online ? `Online${h.connectionType ? ` (${h.connectionType})` : ''}` : 'No internet connection' });
  let gw: Awaited<ReturnType<typeof gatewayHealth>> | null = null;
  try { gw = await gatewayHealth(gateway); } catch (e) { items.push({ key: 'gateway', level: 'FAIL', detail: (e as Error).message }); }
  if (gw) items.push({ key: 'gateway', level: gw.ffmpeg ? 'OK' : 'FAIL', detail: gw.ffmpeg ? `Gateway ${gw.version} ready (${gw.streams}/${gw.maxStreams} streams in use)` : 'Gateway has no ffmpeg — streaming is unavailable' });
  const needKbps = Math.round(streamBitrate(prefs) / 1000) + 160;
  if (opts.measureUpload && gw) {
    try {
      const kbps = await measureUploadKbps(gateway);
      items.push({ key: 'upload', level: kbps < needKbps * 1.3 ? 'WARN' : 'OK', detail: `Measured ${kbps} kbps to the gateway, stream needs ~${needKbps} kbps` });
    } catch (e) { items.push({ key: 'upload', level: 'WARN', detail: `Upload speed unknown (${(e as Error).message}) — use Test connection` }); }
  } else items.push({ key: 'upload', level: 'WARN', detail: 'Upload speed unknown — use Test connection' });
  items.push({ key: 'storage', level: h.freeStorageMb < 0 ? 'WARN' : h.freeStorageMb < 300 ? 'FAIL' : h.freeStorageMb < 2000 ? 'WARN' : 'OK', detail: h.freeStorageMb < 0 ? 'Free storage unknown' : `${h.freeStorageMb} MB available to this app` });
  items.push({ key: 'battery', level: h.batteryPercent < 0 ? 'WARN' : h.charging ? 'OK' : h.batteryPercent < 20 ? 'FAIL' : h.batteryPercent < 50 ? 'WARN' : 'OK',
    detail: `${h.batteryPercent < 0 ? 'Battery level unknown' : `${h.batteryPercent}%${h.charging ? ' (charging)' : ''}`} — long streams use a lot of battery; a power bank is recommended` });
  items.push({ key: 'temperature', level: isCritical(h) ? 'FAIL' : isHot(h) ? 'WARN' : 'OK', detail: h.pressure ? `CPU pressure: ${h.pressure}` : 'Device temperature is not available to web apps; the studio lowers quality automatically if frames start dropping' });
  const mime = pickRecorderMime();
  const canCapture = typeof HTMLCanvasElement !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype;
  items.push({ key: 'encoder', level: mime && canCapture ? 'OK' : 'FAIL', detail: mime && canCapture ? `Browser encoder ${mime} @ ${streamWidth(prefs)}x${streamHeight(prefs)} ${streamFps(prefs)} fps` : 'This browser cannot record video from a canvas — use Chrome, Edge, Firefox or Safari 14.1+' });
  try { RtmpUrl.parse(prefs.serverUrl, streamKey ?? ''); items.push({ key: 'destination', level: 'OK', detail: 'Server URL and stream key entered' }); }
  catch (e) { items.push({ key: 'destination', level: 'FAIL', detail: (e as Error).message }); }
  return items;
}
