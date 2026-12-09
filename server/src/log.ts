// Minimal structured logger that redacts stream keys and access codes. Never pass raw keys here.
const secrets = new Set<string>();
export function registerSecret(s: string | null | undefined) { if (s && s.length >= 4) secrets.add(s); }
export function forgetSecret(s: string | null | undefined) { if (s) secrets.delete(s); }

export function redact(text: string): string {
  let t = text;
  for (const s of secrets) t = t.split(s).join('••••');
  // Facebook-style keys and anything after an rtmp(s) app path.
  t = t.replace(/FB-[A-Za-z0-9_\-?&=]+/g, 'FB-••••');
  t = t.replace(/(rtmps?:\/\/[^\s/]+\/[^\s/]+\/)[^\s'"]+/gi, '$1••••');
  return t;
}

function line(level: string, msg: string, extra?: Record<string, unknown>) {
  const rec = { t: new Date().toISOString(), level, msg: redact(msg), ...(extra ? JSON.parse(redact(JSON.stringify(extra))) : {}) };
  (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(JSON.stringify(rec) + '\n');
}

export const log = {
  info: (m: string, e?: Record<string, unknown>) => line('info', m, e),
  warn: (m: string, e?: Record<string, unknown>) => line('warn', m, e),
  error: (m: string, e?: Record<string, unknown>) => line('error', m, e),
};
