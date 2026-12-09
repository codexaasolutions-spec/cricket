/*
 * Talks to the streaming/sync gateway (server/). Browsers cannot open RTMP(S) sockets or accept
 * incoming connections, so the gateway: (1) turns the composited browser video into RTMPS for
 * Facebook, and (2) relays encrypted two-phone frames. By default it is the server this app came from.
 */
import type { AppSettings } from '../data/settings';

/**
 * Gateway used when the phone has none set: VITE_GATEWAY_URL baked in at build time (PWA hosted on a
 * static host such as Vercel, gateway elsewhere), otherwise the server this app came from.
 */
export function defaultGateway(): string {
  const e = String(import.meta.env.VITE_GATEWAY_URL ?? '').trim();
  if (e) { try { return new URL(e).origin; } catch { /* ignore a malformed build setting */ } }
  return location.origin;
}

export function gatewayBase(settings: AppSettings): string {
  const g = settings.stream.value.gatewayUrl.trim();
  if (g) { try { return new URL(g).origin; } catch { /* fall back */ } }
  return defaultGateway();
}

export function gatewayWs(base: string, path: string): string {
  const u = new URL(path, base);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return u.toString();
}

export interface GatewayHealth { ok: boolean; version: string; ffmpeg: boolean; accessCode: boolean; streams: number; maxStreams: number }

export async function gatewayHealth(base: string, timeoutMs = 5000): Promise<GatewayHealth> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(new URL('/api/health', base), { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(`Gateway answered ${r.status}`);
    const j = (await r.json()) as Record<string, unknown>;
    return {
      ok: j.ok === true, version: String(j.version ?? '?'), ffmpeg: j.ffmpeg === true,
      accessCode: j.accessCodeRequired === true || j.accessCode === true,
      streams: Number(j.activeStreams ?? j.streams ?? 0), maxStreams: Number(j.maxStreams ?? 0),
    };
  } catch (e) {
    throw new Error((e as Error).name === 'AbortError' ? 'Streaming gateway did not answer' : `Streaming gateway not reachable (${(e as Error).message})`);
  } finally { clearTimeout(t); }
}

/** "Test connection": the gateway performs a real RTMP(S) connect + publish handshake, then disconnects. */
/**
 * Checks the access code against the gateway (POST /api/verify-code). `required` is false when the
 * gateway has no code configured, so any code passes there.
 */
export async function verifyAccessCode(base: string, accessCode: string | null): Promise<{ ok: boolean; required: boolean; message: string }> {
  try {
    const r = await fetch(new URL('/api/verify-code', base), {
      method: 'POST', headers: { 'content-type': 'application/json' }, cache: 'no-store',
      body: JSON.stringify({ accessCode: accessCode ?? undefined }),
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; accessCodeRequired?: boolean; message?: string };
    if (r.status === 404) return { ok: true, required: false, message: '' }; // older gateway without the endpoint
    return { ok: j.ok === true, required: j.accessCodeRequired !== false, message: j.message ?? `Gateway answered ${r.status}` };
  } catch (e) {
    return { ok: false, required: true, message: `Streaming gateway not reachable (${(e as Error).message})` };
  }
}

export async function probeDestination(base: string, serverUrl: string, streamKey: string, accessCode: string | null): Promise<{ ok: boolean; message: string; ms?: number }> {
  try {
    const r = await fetch(new URL('/api/probe', base), {
      method: 'POST', headers: { 'content-type': 'application/json' }, cache: 'no-store',
      body: JSON.stringify({ serverUrl, streamKey, accessCode: accessCode ?? undefined }),
    });
    const j = await r.json().catch(() => ({ ok: false, message: `Gateway answered ${r.status}` }));
    return j as { ok: boolean; message: string; ms?: number };
  } catch (e) {
    return { ok: false, message: `Streaming gateway not reachable (${(e as Error).message})` };
  }
}
