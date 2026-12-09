import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { generate } from 'selfsigned';
import ffmpegStatic from 'ffmpeg-static';

export const FFMPEG = (ffmpegStatic as unknown as string | null) ?? 'ffmpeg';
export const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pcbs-gw-'));

export async function freePort(): Promise<number> {
  return new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); }); });
}
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(cond: () => boolean, timeoutMs = 20_000, what = 'condition') {
  const end = Date.now() + timeoutMs;
  while (!cond()) { if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`); await sleep(25); }
}

/** ffmpeg as an RTMP server (accepts exactly one publisher) that records to an FLV file. */
export async function rtmpListener(port: number, out: string): Promise<ChildProcess> {
  const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-listen', '1', '-timeout', '30', '-i', `rtmp://127.0.0.1:${port}/live/test-key`, '-c', 'copy', '-f', 'flv', out], { stdio: ['ignore', 'ignore', 'pipe'] });
  p.stderr!.on('data', () => undefined);
  await sleep(1200);
  return p;
}
export const exited = (p: ChildProcess, timeoutMs = 20_000) => new Promise<boolean>((resolve) => {
  if (p.exitCode != null) return resolve(true);
  const t = setTimeout(() => resolve(false), timeoutMs);
  p.once('exit', () => { clearTimeout(t); resolve(true); });
});

/** Stream info + decode errors of a media file (ffmpeg -i, null output). */
export function inspect(file: string): { info: string; errors: string; frames: number } {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-i', file, '-map', '0', '-f', 'null', '-'], { encoding: 'utf8' });
  const text = r.stderr ?? '';
  const frames = Number(/frame=\s*(\d+)/g.exec([...text.matchAll(/frame=\s*\d+/g)].pop()?.[0] ?? '')?.[1] ?? 0);
  const errs = spawnSync(FFMPEG, ['-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' });
  return { info: text, errors: (errs.stderr ?? '').trim(), frames };
}

/** A MediaRecorder-like WebM (VP8 + Opus) clip. */
export function makeWebm(file: string, seconds: number, size = '640x360') {
  if (fs.existsSync(file)) return;
  const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=30`, '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', String(seconds), '-c:v', 'libvpx', '-b:v', '1M', '-deadline', 'realtime', '-cpu-used', '8', '-g', '30', '-c:a', 'libopus', '-b:a', '96k', '-f', 'webm', file], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`webm generation failed: ${r.stderr}`);
}

let certCache: { key: string; cert: string } | null = null;
export async function testCert() {
  if (!certCache) {
    const p = await generate([{ name: 'commonName', value: '127.0.0.1' }], { keySize: 2048, algorithm: 'sha256',
      extensions: [{ name: 'subjectAltName', altNames: [{ type: 7, ip: '127.0.0.1' }, { type: 2, value: 'localhost' }] }] } as Parameters<typeof generate>[1]);
    certCache = { key: p.private, cert: p.cert };
  }
  return certCache;
}

/** TLS terminator in front of ffmpeg's plain RTMP port (ffmpeg cannot listen for RTMPS). */
export async function tlsProxy(targetPort: number): Promise<{ port: number; close: () => void }> {
  const { key, cert } = await testCert();
  const server = tls.createServer({ key, cert }, (client) => {
    const up = net.connect(targetPort, '127.0.0.1');
    client.pipe(up); up.pipe(client);
    client.on('error', () => up.destroy()); up.on('error', () => client.destroy());
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { port: (server.address() as net.AddressInfo).port, close: () => server.close() };
}

/** Plain TCP proxy whose connections can be cut to simulate a network drop. */
export async function cuttableProxy(getTarget: () => number) {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    const up = net.connect(getTarget(), '127.0.0.1');
    sockets.add(client); sockets.add(up);
    client.pipe(up); up.pipe(client);
    const done = () => { client.destroy(); up.destroy(); sockets.delete(client); sockets.delete(up); };
    client.on('error', done); up.on('error', done); client.on('close', done); up.on('close', done);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { port: (server.address() as net.AddressInfo).port, cut: () => { for (const s of sockets) s.destroy(); sockets.clear(); }, close: () => server.close() };
}
