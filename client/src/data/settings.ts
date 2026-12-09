/*
 * Non-secret settings (port of AppSettings.kt). SharedPreferences → localStorage, StateFlow → a tiny
 * observable store. Secrets never go here: see secure.ts.
 */
import { graphicsFromJson, graphicsSettings, graphicsToJson, type GraphicsSettings } from '../core/overlay';
import { FACEBOOK_SERVER_URL } from '../core/rtmp/url';
import { clamp } from '../core/util';

export type QualityPresetId = 'LOW_480' | 'STANDARD_720' | 'HIGH_720' | 'HIGH_1080';
export interface QualityPreset { id: QualityPresetId; label: string; width: number; height: number; fps: number; bitrate: number }
export const QUALITY_PRESETS: QualityPreset[] = [
  { id: 'LOW_480', label: '480p Low Data', width: 854, height: 480, fps: 25, bitrate: 900_000 },
  { id: 'STANDARD_720', label: '720p Standard', width: 1280, height: 720, fps: 30, bitrate: 2_000_000 },
  { id: 'HIGH_720', label: '720p High Quality', width: 1280, height: 720, fps: 30, bitrate: 3_500_000 },
  { id: 'HIGH_1080', label: '1080p High Quality', width: 1920, height: 1080, fps: 30, bitrate: 5_500_000 },
];
export const presetOf = (id: QualityPresetId) => QUALITY_PRESETS.find((p) => p.id === id) ?? QUALITY_PRESETS[1];

export type OutputOrientation = 'LANDSCAPE' | 'PORTRAIT';

export interface StreamPrefs {
  serverUrl: string;
  preset: QualityPresetId;
  customBitrate: number | null;
  customFps: number | null;
  orientation: OutputOrientation;
  useFrontCamera: boolean;
  /** Preferred camera deviceId (web: lets the user pick a specific lens / USB camera). */
  cameraId: string | null;
  extraRotation: number;
  recordLocally: boolean;
  recordCleanFeed: boolean;
  adaptiveBitrate: boolean;
  lowEndMode: boolean;
  audioStereo: boolean;
  /** Preferred microphone deviceId (Android: AudioDeviceInfo id). */
  preferredMicId: string | null;
  /** Streaming gateway base URL; empty = the server this app was loaded from. */
  gatewayUrl: string;
}

export const defaultStreamPrefs = (): StreamPrefs => ({
  serverUrl: FACEBOOK_SERVER_URL, preset: 'STANDARD_720', customBitrate: null, customFps: null, orientation: 'LANDSCAPE', useFrontCamera: false,
  cameraId: null, extraRotation: 0, recordLocally: false, recordCleanFeed: false, adaptiveBitrate: true, lowEndMode: false, audioStereo: false,
  preferredMicId: null, gatewayUrl: '',
});

export const streamWidth = (s: StreamPrefs) => (s.orientation === 'LANDSCAPE' ? presetOf(s.preset).width : presetOf(s.preset).height);
export const streamHeight = (s: StreamPrefs) => (s.orientation === 'LANDSCAPE' ? presetOf(s.preset).height : presetOf(s.preset).width);
export const streamFps = (s: StreamPrefs) => { const f = clamp(s.customFps ?? presetOf(s.preset).fps, 15, 30); return s.lowEndMode ? Math.min(f, 25) : f; };
export const streamBitrate = (s: StreamPrefs) => clamp(s.customBitrate ?? presetOf(s.preset).bitrate, 300_000, 8_000_000);

export type Language = 'en' | 'ur';

export interface AppPrefs {
  onboardingDone: boolean;
  defaultOvers: number;
  commentaryTts: boolean;
  keepScreenOn: boolean;
  haptics: boolean;
  aiEnabled: boolean;
  aiMinConfidence: number;
  /** Boundary zones as l,t,r,b normalised values separated by ';'. */
  aiZones: string;
  language: Language;
}

export const defaultAppPrefs = (): AppPrefs => ({
  onboardingDone: false, defaultOvers: 20, commentaryTts: false, keepScreenOn: true, haptics: true, aiEnabled: false, aiMinConfidence: 0.6,
  aiZones: '0.88,0.05,1,0.95;0,0.05,0.12,0.95',
  language: typeof navigator !== 'undefined' && navigator.language?.startsWith('ur') ? 'ur' : 'en',
});

type Sub<T> = (v: T) => void;
export class Observable<T> {
  private subs = new Set<Sub<T>>();
  constructor(private v: T) {}
  get value(): T { return this.v; }
  set(v: T) { this.v = v; for (const s of this.subs) s(v); }
  subscribe(s: Sub<T>): () => void { this.subs.add(s); return () => this.subs.delete(s); }
}

export interface KeyValueStorage { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

function memoryStorage(): KeyValueStorage {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

const PREFIX = 'pcbs.';

export class AppSettings {
  readonly stream: Observable<StreamPrefs>;
  readonly app: Observable<AppPrefs>;
  readonly graphics: Observable<GraphicsSettings>;
  readonly looks: Observable<Record<string, string>>;

  constructor(private store: KeyValueStorage = typeof localStorage !== 'undefined' ? localStorage : memoryStorage()) {
    this.stream = new Observable(this.load('stream', defaultStreamPrefs(), sanitizeStream));
    this.app = new Observable(this.load('app', defaultAppPrefs(), sanitizeApp));
    let g = graphicsSettings();
    const gj = store.getItem(PREFIX + 'graphics');
    if (gj) { try { g = graphicsFromJson(gj); } catch { /* keep defaults */ } }
    this.graphics = new Observable(g);
    this.looks = new Observable(this.load('looks', {} as Record<string, string>, (o) => Object.fromEntries(Object.entries(o).filter(([k, v]) => typeof k === 'string' && typeof v === 'string')) as Record<string, string>));
    // Keep other tabs in sync (Android had one process; the web can have several tabs).
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (e) => {
        if (!e.key?.startsWith(PREFIX)) return;
        if (e.key === PREFIX + 'stream') this.stream.set(this.load('stream', defaultStreamPrefs(), sanitizeStream));
        if (e.key === PREFIX + 'app') this.app.set(this.load('app', defaultAppPrefs(), sanitizeApp));
        if (e.key === PREFIX + 'graphics' && e.newValue) { try { this.graphics.set(graphicsFromJson(e.newValue)); } catch { /* ignore */ } }
      });
    }
  }

  private load<T extends object>(k: string, def: T, sanitize: (o: Record<string, unknown>, def: T) => T): T {
    const raw = this.store.getItem(PREFIX + k);
    if (!raw) return def;
    try { const o = JSON.parse(raw); return o && typeof o === 'object' ? sanitize(o, def) : def; } catch { return def; }
  }
  private save(k: string, v: unknown) {
    try { this.store.setItem(PREFIX + k, typeof v === 'string' ? v : JSON.stringify(v)); } catch { /* quota: keep in memory */ }
  }

  updateStream(f: (s: StreamPrefs) => StreamPrefs) { const s = sanitizeStream(f(this.stream.value) as unknown as Record<string, unknown>, defaultStreamPrefs()); this.save('stream', s); this.stream.set(s); }
  updateApp(f: (a: AppPrefs) => AppPrefs) { const a = sanitizeApp(f(this.app.value) as unknown as Record<string, unknown>, defaultAppPrefs()); this.save('app', a); this.app.set(a); }
  updateGraphics(g: GraphicsSettings) { this.save('graphics', graphicsToJson(g)); this.graphics.set(g); }

  savedLooks(): Record<string, string> { return this.looks.value; }
  saveLook(name: string, g: GraphicsSettings) { const l = { ...this.looks.value, [name]: graphicsToJson(g) }; this.save('looks', l); this.looks.set(l); }
  deleteLook(name: string) { const l = { ...this.looks.value }; delete l[name]; this.save('looks', l); this.looks.set(l); }
}

function pick<T>(o: Record<string, unknown>, k: string, def: T, ok: (v: unknown) => boolean): T {
  return ok(o[k]) ? (o[k] as T) : def;
}
const isBool = (v: unknown) => typeof v === 'boolean';
const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown) => typeof v === 'string';
const isNumOrNull = (v: unknown) => v === null || isNum(v);
const isStrOrNull = (v: unknown) => v === null || isStr(v);

function sanitizeStream(o: Record<string, unknown>, d: StreamPrefs): StreamPrefs {
  return {
    serverUrl: pick(o, 'serverUrl', d.serverUrl, isStr),
    preset: pick(o, 'preset', d.preset, (v) => QUALITY_PRESETS.some((p) => p.id === v)),
    customBitrate: pick(o, 'customBitrate', d.customBitrate, isNumOrNull),
    customFps: pick(o, 'customFps', d.customFps, isNumOrNull),
    orientation: pick(o, 'orientation', d.orientation, (v) => v === 'LANDSCAPE' || v === 'PORTRAIT'),
    useFrontCamera: pick(o, 'useFrontCamera', d.useFrontCamera, isBool),
    cameraId: pick(o, 'cameraId', d.cameraId, isStrOrNull),
    extraRotation: pick(o, 'extraRotation', d.extraRotation, (v) => v === 0 || v === 90 || v === 180 || v === 270),
    recordLocally: pick(o, 'recordLocally', d.recordLocally, isBool),
    recordCleanFeed: pick(o, 'recordCleanFeed', d.recordCleanFeed, isBool),
    adaptiveBitrate: pick(o, 'adaptiveBitrate', d.adaptiveBitrate, isBool),
    lowEndMode: pick(o, 'lowEndMode', d.lowEndMode, isBool),
    audioStereo: pick(o, 'audioStereo', d.audioStereo, isBool),
    preferredMicId: pick(o, 'preferredMicId', d.preferredMicId, isStrOrNull),
    gatewayUrl: pick(o, 'gatewayUrl', d.gatewayUrl, isStr),
  };
}

function sanitizeApp(o: Record<string, unknown>, d: AppPrefs): AppPrefs {
  return {
    onboardingDone: pick(o, 'onboardingDone', d.onboardingDone, isBool),
    defaultOvers: clamp(pick(o, 'defaultOvers', d.defaultOvers, isNum), 1, 200),
    commentaryTts: pick(o, 'commentaryTts', d.commentaryTts, isBool),
    keepScreenOn: pick(o, 'keepScreenOn', d.keepScreenOn, isBool),
    haptics: pick(o, 'haptics', d.haptics, isBool),
    aiEnabled: pick(o, 'aiEnabled', d.aiEnabled, isBool),
    aiMinConfidence: clamp(pick(o, 'aiMinConfidence', d.aiMinConfidence, isNum), 0.3, 0.95),
    aiZones: pick(o, 'aiZones', d.aiZones, isStr),
    language: pick(o, 'language', d.language, (v) => v === 'en' || v === 'ur'),
  };
}
