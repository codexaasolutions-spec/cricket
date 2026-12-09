// Port of RtmpTest.kt / ProbeTest.kt for the gateway's Node RTMP stack, plus FLV publishing tests.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EcmaArray, amfDecodeAll, amfEncode } from '../src/rtmp/amf0.js';
import { ByteSource, ChunkReader, ChunkWriter, MessageType } from '../src/rtmp/chunks.js';
import { probeRtmp, RtmpError } from '../src/rtmp/connection.js';
import { RtmpUrl } from '../src/rtmp/url.js';
import { FlvParser } from '../src/rtmp/flv.js';
import { RtmpPublisher, type StreamState } from '../src/rtmp/publisher.js';
import { FFMPEG, cuttableProxy, exited, freePort, inspect, rtmpListener, sleep, testCert, tlsProxy, tmp, waitFor } from './helpers.js';

describe('RtmpUrl', () => {
  it('parses Facebook-style URLs', () => {
    const u = RtmpUrl.parse('rtmps://live-api-s.facebook.com:443/rtmp/', 'FB-123456789-0-AbCdEf_gh');
    expect([u.secure, u.host, u.port, u.app]).toEqual([true, 'live-api-s.facebook.com', 443, 'rtmp']);
    expect(u.tcUrl).toBe('rtmps://live-api-s.facebook.com:443/rtmp');
    expect(String(u)).not.toContain('FB-');
    expect(JSON.stringify({ u })).not.toContain('FB-');
    expect(RtmpUrl.looksLikeFacebookKey('FB-123456789-0-AbCdEf_gh')).toBe(true);
    expect(RtmpUrl.looksLikeFacebookKey('my password')).toBe(false);
    const combined = RtmpUrl.parse('rtmp://example.com/live/abc123');
    expect([combined.port, combined.app, combined.streamKey]).toEqual([1935, 'live', 'abc123']);
    expect(() => RtmpUrl.parse('rtmps://x.com/rtmp/', '')).toThrow('Enter the stream key');
    expect(() => RtmpUrl.parse('https://facebook.com/rtmp/', 'k')).toThrow();
    expect(() => RtmpUrl.parse('rtmps://x.com:99999/rtmp/', 'k')).toThrow();
    expect(() => RtmpUrl.parse('rtmps://x.com/rtmp/', 'has space')).toThrow();
  });
});

describe('AMF0 and chunking', () => {
  it('AMF round trip', () => {
    const data = amfEncode('_result', 1, { code: 'NetConnection.Connect.Success', level: 'status' }, null, true, new EcmaArray({ width: 1280 }));
    const v = amfDecodeAll(data) as unknown[];
    expect(v[0]).toBe('_result'); expect(v[1]).toBe(1);
    expect((v[2] as Record<string, unknown>).code).toBe('NetConnection.Connect.Success');
    expect(v[3]).toBeNull(); expect(v[4]).toBe(true);
    expect((v[5] as Record<string, unknown>).width).toBe(1280);
  });

  it('chunk writer and reader round trip large messages and extended timestamps', async () => {
    const parts: Buffer[] = [];
    const w = new ChunkWriter((b) => parts.push(b));
    w.setChunkSize(4096);
    const big = Buffer.alloc(20_000); for (let i = 0; i < big.length; i++) big[i] = i % 251;
    w.write({ csid: 6, timestamp: 0x1234567, typeId: MessageType.VIDEO, streamId: 1, payload: big });
    w.write({ csid: 5, timestamp: 40, typeId: MessageType.AUDIO, streamId: 1, payload: Buffer.from([1, 2, 3]) });
    const src = new ByteSource();
    src.push(Buffer.concat(parts));
    const r = new ChunkReader(src);
    expect((await r.readMessage()).typeId).toBe(MessageType.SET_CHUNK_SIZE);
    expect(r.chunkSize).toBe(4096);
    const m = await r.readMessage();
    expect(m.timestamp).toBe(0x1234567); expect(m.payload.equals(big)).toBe(true); expect(m.streamId).toBe(1);
    const a = await r.readMessage();
    expect(a.timestamp).toBe(40); expect([...a.payload]).toEqual([1, 2, 3]);
  });
});

describe('RTMP probe ("Test connection")', () => {
  it('refused connection gives a friendly retryable error', async () => {
    const port = await freePort();
    const e = await probeRtmp(RtmpUrl.parse(`rtmp://127.0.0.1:${port}/live/k`)).catch((x) => x);
    expect(e).toBeInstanceOf(RtmpError);
    expect(e.retryable).toBe(true);
    expect(e.userMessage).toContain('refused');
  });

  it('non-RTMP server is detected', async () => {
    const server = net.createServer((s) => { s.once('data', () => s.end('HTTP/1.1 400 Bad Request\r\n\r\n')); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as net.AddressInfo).port;
    const e = await probeRtmp(RtmpUrl.parse(`rtmp://127.0.0.1:${port}/live/k`)).catch((x) => x);
    server.close();
    expect(e.userMessage).toContain('does not speak RTMP');
  });

  it('completes the publish handshake against a real RTMP server', async () => {
    const port = await freePort();
    const ff = await rtmpListener(port, path.join(tmp, 'probe.flv'));
    const ms = await probeRtmp(RtmpUrl.parse(`rtmp://127.0.0.1:${port}/live/`, 'test-key'));
    expect(ms).toBeGreaterThanOrEqual(0);
    ff.kill('SIGKILL');
  });

  it('completes the handshake over RTMPS and verifies the certificate', async () => {
    const port = await freePort();
    const ff = await rtmpListener(port, path.join(tmp, 'probe-tls.flv'));
    const proxy = await tlsProxy(port);
    const { cert } = await testCert();
    // Untrusted certificate is refused...
    const bad = await probeRtmp(RtmpUrl.parse(`rtmps://127.0.0.1:${proxy.port}/live/`, 'test-key')).catch((x) => x);
    expect(bad.userMessage).toMatch(/Secure \(RTMPS\) connection failed|closed the connection/);
    ff.kill('SIGKILL');
    const ff2 = await rtmpListener(port, path.join(tmp, 'probe-tls2.flv'));
    // ...and accepted when trusted.
    const ms = await probeRtmp(RtmpUrl.parse(`rtmps://127.0.0.1:${proxy.port}/live/`, 'test-key'), { ca: cert });
    expect(ms).toBeGreaterThanOrEqual(0);
    ff2.kill('SIGKILL');
    proxy.close();
  });
});

/** H.264/AAC FLV produced by ffmpeg, fed to the publisher in real time. */
function encoderFlv(seconds: number, onTag: Parameters<typeof FlvParser>[0]) {
  const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
    '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '1', '-f', 'flv', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const parser = new FlvParser(onTag);
  p.stdout.on('data', (b: Buffer) => parser.push(b));
  return p;
}

describe('RtmpPublisher', () => {
  for (const secure of [false, true]) {
    it(`publishes H.264 + AAC over ${secure ? 'RTMPS' : 'RTMP'} and reports LIVE only after Publish.Start`, async () => {
      const port = await freePort();
      const out = path.join(tmp, `pub-${secure ? 'rtmps' : 'rtmp'}.flv`);
      const ff = await rtmpListener(port, out);
      const proxy = secure ? await tlsProxy(port) : null;
      const states: StreamState[] = [];
      const { cert } = await testCert();
      const pub = new RtmpPublisher(RtmpUrl.parse(`${secure ? 'rtmps' : 'rtmp'}://127.0.0.1:${proxy?.port ?? port}/live/`, 'test-key'), {
        onState: (s) => states.push(s), connection: secure ? { ca: cert } : undefined,
      });
      expect(pub.stats.state).toBe('IDLE');
      pub.start();
      expect(states).toEqual(['CONNECTING']);
      await waitFor(() => states.includes('LIVE'), 15_000, 'LIVE');
      const enc = encoderFlv(3, (t) => pub.push(t));
      await exited(enc, 30_000);
      await sleep(500);
      const stats = pub.stats;
      pub.stop();
      expect(await exited(ff, 20_000)).toBe(true);
      proxy?.close();
      expect(stats.sentVideoFrames).toBeGreaterThanOrEqual(89); expect(stats.sentVideoFrames).toBeLessThanOrEqual(92);
      expect(stats.droppedVideoFrames).toBe(0);
      const r = inspect(out);
      expect(r.info).toMatch(/Video: h264.*640x360/);
      expect(r.info).toMatch(/Audio: aac.*44100 Hz/);
      expect(r.errors).toBe('');
      expect(states.at(-1)).toBe('STOPPED');
    });
  }

  it('reconnects after a network interruption and resumes on a keyframe', async () => {
    const port1 = await freePort();
    let target = port1;
    const proxy = await cuttableProxy(() => target);
    const out1 = path.join(tmp, 'rc1.flv'), out2 = path.join(tmp, 'rc2.flv');
    const first = await rtmpListener(port1, out1);
    const states: StreamState[] = [];
    const pub = new RtmpPublisher(RtmpUrl.parse(`rtmp://127.0.0.1:${proxy.port}/live/test-key`), { onState: (s) => states.push(s) });
    pub.start();
    await waitFor(() => states.includes('LIVE'), 15_000, 'LIVE');
    const enc = encoderFlv(7, (t) => pub.push(t));
    await sleep(2000);
    const port2 = await freePort();
    const second = await rtmpListener(port2, out2);
    target = port2;
    proxy.cut(); // the "network" goes away
    first.kill('SIGKILL');
    await waitFor(() => states.filter((s) => s === 'LIVE').length >= 2, 20_000, 'second LIVE');
    await exited(enc, 30_000);
    await sleep(500);
    const stats = pub.stats;
    pub.stop();
    await exited(second, 20_000);
    proxy.close();
    expect(states).toContain('RECONNECTING');
    expect(stats.reconnects).toBeGreaterThanOrEqual(1);
    const r = inspect(out2);
    expect(r.info).toMatch(/Video: h264/);
    expect(r.errors).toBe('');
    expect(fs.statSync(out2).size).toBeGreaterThan(10_000);
  });
});
