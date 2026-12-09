import type { IncomingMessage } from 'node:http';
import { timingSafeEqual, createHash } from 'node:crypto';
import os from 'node:os';
import type { Config } from './config.js';

export function clientIp(req: IncomingMessage, cfg: Config): string {
  if (cfg.trustProxy) {
    const xf = req.headers['x-forwarded-for'];
    const first = (Array.isArray(xf) ? xf[0] : xf)?.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

/** Same-origin (or explicitly allowed) browser requests only. Non-browser clients send no Origin. */
export function originAllowed(req: IncomingMessage, cfg: Config): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (cfg.allowedOrigins.includes(origin)) return true;
  try {
    const o = new URL(origin);
    const host = (cfg.trustProxy ? (req.headers['x-forwarded-host'] as string | undefined) : undefined) ?? req.headers.host;
    return o.host === host;
  } catch { return false; }
}

export function codeMatches(cfg: Config, given: unknown): boolean {
  if (!cfg.accessCode) return true;
  if (typeof given !== 'string') return false;
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(cfg.accessCode).digest();
  return timingSafeEqual(a, b);
}

export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  return out;
}
