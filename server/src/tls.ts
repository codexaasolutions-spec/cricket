// HTTPS material: your own certificate files, or a self-signed certificate for LAN use (generated once
// and stored in DATA_DIR/certs). Browsers require HTTPS for camera, microphone, service workers and
// installation; with a self-signed certificate each phone must accept the warning once.
import fs from 'node:fs';
import path from 'node:path';
import { generate } from 'selfsigned';
import type { Config } from './config.js';
import { lanAddresses } from './net.js';
import { log } from './log.js';

export async function tlsMaterial(cfg: Config): Promise<{ key: string; cert: string } | null> {
  if (cfg.httpsMode === 'off') return null;
  if (cfg.httpsMode === 'files') {
    if (!cfg.tlsCertFile || !cfg.tlsKeyFile) throw new Error('HTTPS_MODE=files needs TLS_CERT_FILE and TLS_KEY_FILE');
    return { cert: fs.readFileSync(cfg.tlsCertFile, 'utf8'), key: fs.readFileSync(cfg.tlsKeyFile, 'utf8') };
  }
  const dir = path.join(cfg.dataDir, 'certs');
  const certFile = path.join(dir, 'selfsigned.crt');
  const keyFile = path.join(dir, 'selfsigned.key');
  const ips = lanAddresses();
  const metaFile = path.join(dir, 'selfsigned.json');
  try {
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as { ips: string[]; notAfter: number };
    if (meta.notAfter > Date.now() + 7 * 86400_000 && ips.every((ip) => meta.ips.includes(ip))) {
      return { cert: fs.readFileSync(certFile, 'utf8'), key: fs.readFileSync(keyFile, 'utf8') };
    }
  } catch { /* generate */ }
  const notAfter = new Date(Date.now() + 365 * 86400_000);
  const pems = await generate([{ name: 'commonName', value: 'Pocket Cricket Gateway' }], {
    keySize: 2048, notAfterDate: notAfter, algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }, ...ips.map((ip) => ({ type: 7 as const, ip }))] },
    ],
  } as Parameters<typeof generate>[1]);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(certFile, pems.cert);
  fs.writeFileSync(keyFile, pems.private, { mode: 0o600 });
  fs.writeFileSync(metaFile, JSON.stringify({ ips, notAfter: notAfter.getTime() }));
  log.info('generated self-signed certificate', { ips, fingerprint: pems.fingerprint });
  return { cert: pems.cert, key: pems.private };
}
