// WebCrypto equivalents of the Kotlin Crypto object (HMAC-SHA256, base64, constant-time compare, nonces).
const enc = new TextEncoder();

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new Error('WebCrypto is unavailable. Open the app over HTTPS (or localhost).');
  return s;
}

const keyCache = new WeakMap<Uint8Array, CryptoKey>();
async function hmacKey(key: Uint8Array): Promise<CryptoKey> {
  let k = keyCache.get(key);
  if (!k) {
    k = await subtle().importKey('raw', key as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    keyCache.set(key, k);
  }
  return k;
}

export async function hmac(key: Uint8Array, message: string): Promise<Uint8Array> {
  const sig = await subtle().sign('HMAC', await hmacKey(key), enc.encode(message) as BufferSource);
  return new Uint8Array(sig);
}

export function b64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
export function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export const b64url = (bytes: Uint8Array) => b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export function fromB64url(s: string): Uint8Array {
  const t = s.replace(/-/g, '+').replace(/_/g, '/');
  return fromB64(t + '='.repeat((4 - (t.length % 4)) % 4));
}

export async function hmacB64(key: Uint8Array, message: string): Promise<string> {
  return b64(await hmac(key, message));
}

export function equalsConstantTime(a: string, b: string): boolean {
  const x = enc.encode(a), y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

export const nonce = () => b64(randomBytes(16));

/** Uniform random index below n (rejection sampling, no modulo bias). */
export function randomIndex(n: number): number {
  const limit = Math.floor(256 / n) * n;
  for (;;) {
    const v = randomBytes(1)[0];
    if (v < limit) return v % n;
  }
}

export const utf8 = (s: string) => enc.encode(s);
