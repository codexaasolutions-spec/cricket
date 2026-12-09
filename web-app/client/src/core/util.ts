/*
 * Small helpers that reproduce JVM behaviour exactly, so the web app produces the same text,
 * commentary and exports as the Kotlin app for the same match.
 */

/** java.lang.String.hashCode() (UTF-16 code units, 32-bit overflow). */
export function javaHashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}

/**
 * String.format(Locale.US, "%.Nf", x): Java rounds HALF_UP on the shortest decimal
 * representation of the double (so 1.005 → "1.01"), while Number.toFixed rounds the binary value.
 */
export function formatFixed(x: number, digits: number): string {
  if (!Number.isFinite(x)) return x > 0 ? 'Infinity' : x < 0 ? '-Infinity' : 'NaN';
  const sign = x < 0 ? '-' : '';
  const s = String(Math.abs(x));
  if (/e/i.test(s)) return sign + Math.abs(x).toFixed(digits);
  const [intPart, frac = ''] = s.split('.');
  if (frac.length <= digits) return sign + intPart + (digits > 0 ? '.' + frac.padEnd(digits, '0') : '');
  // Round HALF_UP on the decimal string.
  const d = (intPart + frac.slice(0, digits)).split('').map(Number);
  if (frac.charCodeAt(digits) >= 53 /* '5' */) {
    let i = d.length - 1;
    while (i >= 0 && d[i] === 9) d[i--] = 0;
    if (i < 0) d.unshift(1);
    else d[i]++;
  }
  const all = d.join('');
  const intLen = all.length - digits;
  const out = digits > 0 ? `${all.slice(0, intLen)}.${all.slice(intLen)}` : all;
  return (sign && /[1-9]/.test(out) ? sign : '') + out;
}

/** Java integer division for non-negative or mixed operands (truncates toward zero). */
export function idiv(a: number, b: number): number {
  return Math.trunc(a / b);
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** RFC 4122 v4 UUID (crypto.randomUUID where available). */
export function uuid(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const b = new Uint8Array(16);
  (c ?? { getRandomValues: (a: Uint8Array) => a.map(() => Math.floor(Math.random() * 256)) }).getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Kotlin's String.replaceFirstChar { it.uppercase() }. */
export function capitalize(s: string): string {
  return s.length ? s[0].toUpperCase() + s.slice(1) : s;
}
