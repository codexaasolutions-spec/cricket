/*
 * Encrypted secret storage (port of SecureStore.kt). The Android Keystore becomes a WebCrypto
 * AES-256-GCM key generated as NON-EXTRACTABLE and kept in IndexedDB: script can use it to
 * encrypt/decrypt, but its raw bytes can never be read or exported. Only ciphertext is stored.
 * Secrets are never put in localStorage, backups, logs or URLs.
 */
import type { Db } from './db';

const KEY_ID = '__key_v1';

export class SecureStore {
  private keyPromise: Promise<CryptoKey> | null = null;
  constructor(private db: Db) {}

  private key(): Promise<CryptoKey> {
    if (!this.keyPromise) {
      this.keyPromise = (async () => {
        const row = await this.db.get('secure', KEY_ID);
        if (row && row.value instanceof CryptoKey) return row.value;
        const k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
        await this.db.put('secure', { key: KEY_ID, value: k });
        return k;
      })();
    }
    return this.keyPromise;
  }

  async put(name: string, value: string | null | undefined): Promise<void> {
    if (name === KEY_ID) throw new Error('reserved');
    if (!value) { await this.db.delete('secure', name); return; }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await this.key(), new TextEncoder().encode(value));
    await this.db.put('secure', { key: name, value: { iv, ct: new Uint8Array(ct) } });
  }

  async get(name: string): Promise<string | null> {
    const row = await this.db.get('secure', name);
    const v = row?.value as { iv?: Uint8Array; ct?: Uint8Array } | undefined;
    if (!v?.iv || !v.ct) return null;
    try {
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: v.iv as BufferSource }, await this.key(), v.ct as BufferSource);
      return new TextDecoder().decode(pt);
    } catch {
      // Key lost (site data partly cleared): the secret cannot be recovered; ask the user again.
      await this.db.delete('secure', name);
      return null;
    }
  }

  async has(name: string): Promise<boolean> {
    return (await this.db.get('secure', name)) != null;
  }

  static readonly STREAM_KEY = 'facebook_stream_key';
  static readonly GATEWAY_ACCESS_CODE = 'gateway_access_code';
  /** Two-phone mode: secrets of the camera phone's pairing session, so a refresh keeps paired controllers working. */
  static readonly PAIRING = 'pairing_session';
  /** Controller phone: the last paired session (room + secret), so it reconnects after a refresh. */
  static readonly CONTROLLER = 'controller_session';
}
