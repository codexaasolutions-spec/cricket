import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Observable } from '../data/settings';
import type { Table } from '../data/repository';
import { useServices } from './services';

export function useObservable<T>(o: Observable<T>): T {
  return useSyncExternalStore((cb) => o.subscribe(cb), () => o.value, () => o.value);
}

/** Runs an async repository query and re-runs it whenever one of the given tables changes (like Room Flows). */
export function useQuery<T>(load: () => Promise<T>, tables: Table[], deps: unknown[] = []): { data: T | undefined; error: string | null; reload: () => void } {
  const { repo } = useServices();
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const run = useCallback(() => {
    const n = ++seq.current;
    loadRef.current().then((v) => { if (n === seq.current) { setData(v); setError(null); } }, (e) => { if (n === seq.current) setError((e as Error).message); });
  }, []);
  useEffect(() => {
    run();
    return repo.subscribe((changed) => { if (tables.some((t) => changed.has(t))) run(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, reload: run };
}

/** Object URL for an image stored in IndexedDB (logos / photos), revoked automatically. */
export function useImageUrl(key: string | null | undefined): string | null {
  const { repo } = useServices();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let u: string | null = null;
    let alive = true;
    if (key) repo.image(key).then((b) => { if (alive && b) { u = URL.createObjectURL(b); setUrl(u); } });
    else setUrl(null);
    return () => { alive = false; if (u) URL.revokeObjectURL(u); };
  }, [key, repo]);
  return url;
}

/** Keeps the screen awake while mounted (Wake Lock API), re-acquiring after tab switches. */
export function useWakeLock(enabled: boolean) {
  useEffect(() => {
    if (!enabled || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let alive = true;
    const get = async () => { try { if (document.visibilityState === 'visible') lock = await navigator.wakeLock.request('screen'); } catch { /* denied / unsupported */ } };
    const onVis = () => { if (alive && document.visibilityState === 'visible') void get(); };
    void get();
    document.addEventListener('visibilitychange', onVis);
    return () => { alive = false; document.removeEventListener('visibilitychange', onVis); void lock?.release().catch(() => undefined); };
  }, [enabled]);
}

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), intervalMs); return () => clearInterval(t); }, [intervalMs]);
  return now;
}

export function vibrate(enabled: boolean, ms = 12) {
  if (enabled && 'vibrate' in navigator) { try { navigator.vibrate(ms); } catch { /* ignore */ } }
}
