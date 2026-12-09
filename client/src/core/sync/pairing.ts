// Port of sync/Pairing.kt for the web: QR codes carry a link to this PWA. The room id is in the query
// (the relay needs it); the 256-bit secret is in the URL #fragment, which browsers never send to servers.
import { b64url, fromB64url, randomBytes, randomIndex, utf8 } from './crypto';

export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L confusion

export interface PairingSecrets { qrSecret: Uint8Array; manualCode: string; expiresAtMillis: number }

export const PairingSecrets = {
  generate(validForMillis = 10 * 60_000, now = Date.now()): PairingSecrets {
    const code = Array.from({ length: 10 }, () => CODE_ALPHABET[randomIndex(CODE_ALPHABET.length)]).join('');
    return { qrSecret: randomBytes(32), manualCode: code, expiresAtMillis: now + validForMillis };
  },
  isExpired: (s: PairingSecrets, now: number) => now > s.expiresAtMillis,
  normalizeCode: (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, ''),
  toJson: (s: PairingSecrets) => ({ qrSecret: b64url(s.qrSecret), manualCode: s.manualCode, expiresAtMillis: s.expiresAtMillis }),
  fromJson: (o: { qrSecret: string; manualCode: string; expiresAtMillis: number }): PairingSecrets =>
    ({ qrSecret: fromB64url(o.qrSecret), manualCode: o.manualCode, expiresAtMillis: o.expiresAtMillis }),
};

export type KeyKind = 'QR' | 'CODE';

/** What the scoring phone learns from scanning the QR code (or typing room + code). */
export interface PairingInfo { room: string; secret: Uint8Array; keyKind: KeyKind; expiresAtMillis: number; sessionName: string }

/** Room ids: 8 chars from the code alphabet (≈40 bits) — not secret, only routes frames on the relay. */
export function newRoomId(): string {
  return Array.from({ length: 8 }, () => CODE_ALPHABET[randomIndex(CODE_ALPHABET.length)]).join('');
}
export const isValidRoom = (r: string) => /^[A-Z0-9]{6,16}$/.test(r);

export const PairingInfo = {
  forQr: (room: string, secrets: PairingSecrets, sessionName: string): PairingInfo =>
    ({ room, secret: secrets.qrSecret, keyKind: 'QR', expiresAtMillis: secrets.expiresAtMillis, sessionName }),

  forManualCode: (room: string, code: string): PairingInfo =>
    ({ room: PairingSecrets.normalizeCode(room), secret: utf8(PairingSecrets.normalizeCode(code)), keyKind: 'CODE', expiresAtMillis: Number.MAX_SAFE_INTEGER, sessionName: '' }),

  /** Link encoded in the QR code. */
  toUrl(info: PairingInfo, appBase: string): string {
    const u = new URL(appBase);
    u.search = `?pair=1&room=${encodeURIComponent(info.room)}`;
    u.hash = `v=1&s=${b64url(info.secret)}&e=${info.expiresAtMillis}&n=${encodeURIComponent(info.sessionName)}`;
    return u.toString();
  },

  /** Parses a scanned link. Throws for anything that is not ours. */
  parse(url: string): PairingInfo {
    let u: URL;
    try { u = new URL(url); } catch { throw new Error('Not a Pocket Cricket pairing code'); }
    if (u.searchParams.get('pair') !== '1') throw new Error('Not a Pocket Cricket pairing code');
    const room = u.searchParams.get('room') ?? '';
    if (!isValidRoom(room)) throw new Error('Missing room');
    const h = new URLSearchParams(u.hash.replace(/^#/, ''));
    if (h.get('v') !== '1') throw new Error('Unsupported pairing version');
    const s = h.get('s');
    if (!s) throw new Error('Missing secret');
    let secret: Uint8Array;
    try { secret = fromB64url(s); } catch { throw new Error('Bad secret'); }
    if (secret.length !== 32) throw new Error('Bad secret');
    const e = Number(h.get('e'));
    if (!Number.isFinite(e) || !h.get('e')) throw new Error('Missing expiry');
    return { room, secret, keyKind: 'QR', expiresAtMillis: e, sessionName: h.get('n') ?? '' };
  },
};
