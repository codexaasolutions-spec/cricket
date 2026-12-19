/*
 * Measures the real outgoing broadcast, not the preview: Chrome gets a synthetic 30 fps camera whose every frame carries
 * its number as a barcode, the built app streams it through the gateway to a local RTMP server, and the received
 * video is decoded to count repeated / skipped camera frames and to measure movement and flicker of a static background.
 *
 *   npm run build && npm run stability          env: SECONDS=20 CPU=1 (4 = phone-like slowdown) PRESET=STANDARD_720 OUT=report.json
 */
import 'fake-indexeddb/auto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { startServer } from '../server/src/server.js';
import type { Config } from '../server/src/config.js';
import { FFMPEG, freePort, rtmpListener, sleep, exited } from '../server/tests/helpers.js';
import { openAppDb } from '../client/src/data/db.js';
import { Repository } from '../client/src/data/repository.js';
import { DemoMatch } from '../client/src/core/scoring/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = process.env.DIST ?? path.resolve(here, '..', 'client', 'dist');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pcbs-stab-'));
const SECONDS = Number(process.env.SECONDS ?? 20), CPU = Number(process.env.CPU ?? 1), PRESET = process.env.PRESET ?? 'STANDARD_720';
const CHROME = process.env.CHROME_PATH ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => fs.existsSync(p));

const W = 1280, H = 720, N = 300, BITS = 9;
/** Barcode cells: 40 px wide, clear of the scorebar (bottom) and title bug (top). */
const BAR = { x: 440, y: 300, cell: 40, h: 60 };

/** MJPEG camera clip: static detailed ground + barcode + a "player" crossing at constant speed. */
function makeCamera(file: string) {
  const luma = Buffer.alloc(W * H);
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let by = 0; by < H; by += 4) for (let bx = 0; bx < W; bx += 4) {
    const v = 90 + 50 * Math.sin(bx / 23) * Math.cos(by / 17) + rnd() * 40;
    for (let y = by; y < by + 4; y++) for (let x = bx; x < bx + 4; x++) luma[y * W + x] = v;
  }
  const raw = path.join(work, 'cam.yuv');
  const fd = fs.openSync(raw, 'w');
  const chroma = Buffer.alloc((W * H) / 2, 120);
  for (let n = 0; n < N; n++) {
    const f = Buffer.from(luma);
    const rect = (x0: number, y0: number, w: number, h: number, v: number) => { for (let y = y0; y < y0 + h; y++) f.fill(v, y * W + x0, y * W + Math.min(W, x0 + w)); };
    rect(BAR.x - 20, BAR.y - 20, BITS * BAR.cell + 40, BAR.h + 40, 128);
    for (let b = 0; b < BITS; b++) rect(BAR.x + b * BAR.cell, BAR.y, BAR.cell, BAR.h, (n >> b) & 1 ? 235 : 16);
    rect((n * 4) % (W - 40), 440, 40, 90, 220);
    fs.writeSync(fd, f); fs.writeSync(fd, chroma);
  }
  fs.closeSync(fd);
  const r = spawnSync(FFMPEG, ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${W}x${H}`, '-r', '30', '-i', raw, '-c:v', 'mjpeg', '-q:v', '3', '-f', 'mjpeg', file]);
  if (r.status !== 0) throw new Error(String(r.stderr));
  fs.unlinkSync(raw);
}

export interface Report { seconds: number; frames: number; unreadable: number; repeated: number; skipped: number; badCadencePct: number; longestFreezeFrames: number; staticFlicker: number; keyframePulse: number; staticShiftPx: number }

/** Camera picture numbers found in the received video, one per frame; -1 where the barcode is not readable (e.g. zoomed in). */
function pictureNumbers(px: Buffer, count: number): number[] {
  const size = W * H, ids: number[] = [];
  for (let i = 0; i < count; i++) {
    let id = 0, ok = true;
    for (let b = 0; b < BITS; b++) {
      let s = 0;
      for (let y = 20; y < 40; y += 4) for (let x = 14; x < 26; x += 4) s += px[i * size + (BAR.y + y) * W + BAR.x + b * BAR.cell + x];
      s /= 15;
      if (s > 160) id |= 1 << b; else if (s > 90) ok = false;
    }
    ids.push(ok && id < N ? id : -1);
  }
  return ids;
}

function analyse(flv: string): Report {
  // Skip the first seconds (encoder start-up) and judge the steady broadcast. 1080p/480p outputs are scaled back to the camera size.
  const r = spawnSync(FFMPEG, ['-v', 'error', '-i', flv, '-ss', '4', '-an', '-fps_mode', 'passthrough', '-vf', `scale=${W}:${H}`, '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 2 ** 31 - 1, windowsHide: true });
  const px = r.stdout, size = W * H, count = Math.floor(px.length / size);
  const ids = pictureNumbers(px, count);
  let repeated = 0, skipped = 0, pairs = 0, freeze = 0, longest = 0;
  for (let i = 1; i < count; i++) {
    if (ids[i] < 0 || ids[i - 1] < 0) continue;
    const d = (ids[i] - ids[i - 1] + N) % N;
    pairs++;
    if (d === 0) { repeated++; longest = Math.max(longest, ++freeze); } else { freeze = 0; if (d > 1 && d < N / 2) skipped += d - 1; }
  }
  // Static ground between barcode and edges: mean absolute change between frames = visible shimmer.
  const region = { x: 60, y: 260, w: 300, h: 140 };
  const diffs: number[] = [];
  for (let i = 1; i < count; i++) {
    let s = 0;
    for (let y = region.y; y < region.y + region.h; y += 2) for (let x = region.x; x < region.x + region.w; x += 2) s += Math.abs(px[i * size + y * W + x] - px[(i - 1) * size + y * W + x]);
    diffs.push(s / ((region.w * region.h) / 4));
  }
  const sorted = [...diffs].sort((a, b) => a - b);
  // Global shift of the static ground against the first frame (integer search ±3 px).
  let shift = 0;
  for (let i = 15; i < count; i += 15) {
    let best = Infinity, at = 0;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      let s = 0;
      for (let y = region.y; y < region.y + region.h; y += 5) for (let x = region.x; x < region.x + region.w; x += 5) s += Math.abs(px[i * size + (y + dy) * W + x + dx] - px[y * W + x]);
      if (s < best) { best = s; at = Math.hypot(dx, dy); }
    }
    shift = Math.max(shift, at);
  }
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return { seconds: round(count / 30), frames: count, unreadable: ids.filter((v) => v < 0).length, repeated, skipped, badCadencePct: round((100 * (repeated + skipped)) / Math.max(1, pairs)),
    longestFreezeFrames: longest, staticFlicker: round(diffs.reduce((a, b) => a + b, 0) / diffs.length), keyframePulse: round(sorted[Math.floor(sorted.length * 0.99)] ?? 0), staticShiftPx: round(shift) };
}

/** SYNC=1: the camera and microphone are replaced by a flash and a beep made at the same instant, once per second. */
const SYNC_SOURCE = `navigator.mediaDevices.getUserMedia = async (c) => {
  const s = new MediaStream(), cv = Object.assign(document.createElement('canvas'), { width: 1280, height: 720 }), g = cv.getContext('2d');
  const ac = new AudioContext(), osc = ac.createOscillator(), gain = ac.createGain(), out = ac.createMediaStreamDestination();
  osc.frequency.value = 1000; gain.gain.value = 0; osc.connect(gain).connect(out); osc.start();
  let beat = -1;
  setInterval(() => { const t = performance.now(), on = t % 1000 < 200; g.fillStyle = on ? '#fff' : '#000'; g.fillRect(0, 0, 1280, 720); g.fillStyle = '#888'; g.fillRect((t / 10) % 1200, 600, 40, 40);
    const b = Math.floor(t / 1000); if (b !== beat) { beat = b; gain.gain.setValueAtTime(0.8, ac.currentTime); gain.gain.setValueAtTime(0, ac.currentTime + 0.2); } }, 33);
  if (c.video) s.addTrack(cv.captureStream(30).getVideoTracks()[0]);
  if (c.audio) s.addTrack(out.stream.getAudioTracks()[0]);
  return s; };`;

/** Sound minus picture in ms (positive: sound is late), median over all beats. */
function syncOffset(flv: string) {
  const run = (a: string[]) => spawnSync(FFMPEG, ['-v', 'error', '-i', flv, ...a, 'pipe:1'], { maxBuffer: 2 ** 31 - 1, windowsHide: true }).stdout;
  const v = run(['-an', '-vf', 'crop=200:100:540:300,scale=1:1:flags=area,fps=100:start_time=0', '-pix_fmt', 'gray', '-f', 'rawvideo']);
  const raw = run(['-vn', '-af', 'aresample=8000:async=1:first_pts=0', '-ac', '1', '-f', 's16le']);
  const a = new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + (raw.length & ~1)));
  const flashes: number[] = [], beeps: number[] = [];
  for (let i = 1; i < v.length; i++) if (v[i] > 128 && v[i - 1] <= 128) flashes.push(i * 10);
  for (let i = 0, quiet = 0; i < a.length; i++) { if (Math.abs(a[i]) > 3000) { if (quiet > 2000) beeps.push(i / 8); quiet = 0; } else quiet++; }
  const d = flashes.filter((t) => t > 4000).map((f) => beeps.map((b) => b - f).sort((x, y) => Math.abs(x) - Math.abs(y))[0]).filter((x) => x != null).sort((x, y) => x - y);
  return { beats: d.length, soundMinusPictureMs: Math.round(d[d.length >> 1]), from: Math.round(d[0]), to: Math.round(d[d.length - 1]) };
}

/** REPLAY=1: reviews an older ball in the Replay room while live and checks what the viewers received. */
async function checkReplay(x: { ev: (e: string) => Promise<any>; until: (e: string, what: string, ms?: number) => Promise<any>; shot: (name: string) => Promise<void> }) {
  const { ev, until, shot } = x;
  const ok = (v: unknown, what: string) => { if (!v) throw new Error(`FAILED: ${what}`); console.log('ok -', what); };
  const click = (label: string) => until(`(() => { const b = [...document.querySelectorAll('button')].filter(b => (b.innerText.trim() === '${label}' || b.getAttribute('aria-label') === '${label}') && !b.disabled).pop(); if (!b) return false; b.click(); return true; })()`, label, 15_000);
  const canvas = `document.querySelector('section[aria-label="Replay room"] canvas')`;
  const shown = () => ev(`(() => { const d = ${canvas}.getContext('2d').getImageData(${BAR.x}, ${BAR.y + 30}, ${BITS * BAR.cell}, 1).data; let id = 0; for (let b = 0; b < ${BITS}; b++) if (d[(b * ${BAR.cell} + 20) * 4] > 130) id |= 1 << b; return id; })()`) as Promise<number>;
  const live = () => ev(`(() => { const c = [...document.querySelectorAll('canvas')].find(c => c.broadcastDiagnostics); const d = c.getContext('2d').getImageData(${BAR.x}, ${BAR.y + 30}, ${BITS * BAR.cell}, 1).data; let id = 0; for (let b = 0; b < ${BITS}; b++) if (d[(b * ${BAR.cell} + 20) * 4] > 130) id |= 1 << b; return id; })()`) as Promise<number>;
  const diff = (a: number, b: number) => (a - b + N) % N;
  await sleep(9000);
  const atBall = await live(); await click('1');
  await sleep(7000); await click('2'); await sleep(4000);
  await click('Replay room'); await sleep(500);
  await until(`(() => { const c = [...document.querySelectorAll('section[aria-label="Replay room"] .chip')].filter(c => /^\\d+\\.\\d/.test(c.innerText) && !c.innerText.endsWith("x")); if (c.length < 2) return false; c[c.length - 2].click(); return true; })()`, 'chip of the older ball');
  await sleep(1500); await click('Pause'); await sleep(400);
  const first = await shown(), back = diff(atBall, first);
  ok(back > 150 && back < 290, `older ball opens before the scorer's tap (${(back / 30).toFixed(1)} s before)`);
  await click('Next frame'); await sleep(400); ok(diff(await shown(), first) === 1, 'next frame is exactly the next camera picture');
  for (let i = 0; i < 5; i++) await click('Previous frame');
  await sleep(700); ok(diff(first, await shown()) === 4, 'five steps back are exactly five pictures');
  await shot('room');
  const paused = await shown();
  await click('TAKE TO AIR'); await sleep(2000);
  ok(await live() === paused, 'viewers see the same paused picture');
  await ev(`(() => { const r = ${canvas}.getBoundingClientRect(); for (let i = 0; i < 6; i++) ${canvas}.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.55, bubbles: true, cancelable: true })); })()`);
  await sleep(1500); await shot('zoomed-on-air');
  await click('Reset zoom'); await click('0.5x'); await click('Play'); await sleep(5000);
  await click('BACK TO LIVE'); await sleep(1500);
  const a = await live(); await sleep(500); const b = await live();
  ok(diff(b, a) > 10 && diff(b, a) < 25, 'live picture runs again');
  await click('1x'); await click('Last 20 s');
  await until(`![...document.querySelectorAll('button')].some(b => b.innerText.trim() === 'Pause') || true`, 'playing');
  const ids: number[] = await ev(`new Promise((res) => { const out = [], end = performance.now() + 12000, c = ${canvas}; const f = () => { const d = c.getContext('2d').getImageData(${BAR.x}, ${BAR.y + 30}, ${BITS * BAR.cell}, 1).data; let id = 0; for (let b = 0; b < ${BITS}; b++) if (d[(b * ${BAR.cell} + 20) * 4] > 130) id |= 1 << b; if (out.at(-1) !== id) out.push(id); performance.now() < end ? requestAnimationFrame(f) : res(out); }; f(); })`);
  const gaps = ids.slice(6).filter((v, i) => diff(v, ids[i + 5]) !== 1).length;
  ok(ids.length > 300 && gaps < ids.length * 0.05, `the time of the replay itself was recorded too (${ids.length} pictures, ${gaps} gaps)`);
  console.log('stored', await ev(`[...document.querySelectorAll('section[aria-label="Replay room"] details p')].map(p => p.textContent).join(' ')`));
}

/** Runs of steady playback in the received stream: "start+pictures/frames". */
function playback(flv: string) {
  const r = spawnSync(FFMPEG, ['-v', 'error', '-i', flv, '-an', '-fps_mode', 'passthrough', '-vf', `scale=${W}:${H}`, '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: 2 ** 31 - 1, windowsHide: true });
  const ids = pictureNumbers(r.stdout, Math.floor(r.stdout.length / (W * H)));
  const runs: { from: number; pictures: number; frames: number }[] = [];
  let last = -1;
  for (const id of ids) {
    const run = runs.at(-1), d = (id - last + N) % N;
    if (run && id >= 0 && last >= 0 && d <= 3) { run.pictures += d; run.frames++; }
    else if (id >= 0 || last >= 0) runs.push({ from: id, pictures: 0, frames: 1 });
    else if (run) run.frames++;
    last = id;
  }
  return runs.filter((x) => x.frames > 5).map((x) => `${x.from < 0 ? 'zoomed' : `#${x.from} +${x.pictures}`} in ${x.frames} frames`);
}

async function main() {
  if (process.env.ANALYSE) { console.log(JSON.stringify(analyse(process.env.ANALYSE))); return; }
  if (!CHROME) throw new Error('Chrome not found; set CHROME_PATH');
  const camera = path.join(work, 'camera.mjpeg');
  makeCamera(camera);
  const engine = DemoMatch.play(7, DemoMatch.config(), 40);
  const repo = new Repository(await openAppDb('stab'));
  await repo.createMatch(engine.config, engine.getEvents());
  const backup = path.join(work, 'backup.json');
  fs.writeFileSync(backup, await repo.exportBackup(false));
  const cfg: Config = { host: '127.0.0.1', port: await freePort(), httpsMode: 'off', tlsCertFile: null, tlsKeyFile: null, dataDir: path.join(work, 'data'), staticDir: dist,
    accessCode: null, allowedRtmpHosts: [], allowedOrigins: [], maxStreams: 2, maxRooms: 5, maxControllersPerRoom: 4, trustProxy: false, ffmpegPath: FFMPEG, videoEncoder: 'libx264', x264Preset: 'veryfast' };
  const gw = await startServer(cfg, null);
  const base = `http://localhost:${gw.port}`, rtmpPort = await freePort(), flv = path.join(work, 'received.flv');
  const profile = path.join(work, 'chrome');
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${camera}`, '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', 'about:blank'], { stdio: 'ignore' });
  let listener: Awaited<ReturnType<typeof rtmpListener>> | null = null;
  let ws: WebSocket | null = null;
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; !fs.existsSync(portFile) || fs.readFileSync(portFile, 'utf8').split('\n').length < 2; i++) { if (i > 200) throw new Error('Chrome did not start'); await sleep(100); }
    const [port, wsPath] = fs.readFileSync(portFile, 'utf8').split('\n');
    ws = new WebSocket(`ws://127.0.0.1:${port.trim()}${wsPath.trim()}`, { perMessageDeflate: false });
    await new Promise((res, rej) => { ws!.once('open', res); ws!.once('error', rej); });
    let id = 0;
    const waiting = new Map<number, (m: any) => void>();
    ws.on('message', (d) => { const m = JSON.parse(String(d)); waiting.get(m.id)?.(m); waiting.delete(m.id); });
    const call = (method: string, params: object = {}, sessionId?: string) => new Promise<any>((res, rej) => { waiting.set(++id, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result))); ws!.send(JSON.stringify({ id, method, params, sessionId })); });
    const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
    const send = (m: string, p: object = {}) => call(m, p, sessionId);
    const ev = async (expression: string) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value; };
    const until = async (expression: string, what: string, ms = 40_000) => { const end = Date.now() + ms; for (;;) { const v = await ev(expression).catch(() => null); if (v) return v; if (Date.now() > end) throw new Error(`Timed out: ${what}\n${await ev('document.body.innerText')}`); await sleep(150); } };
    await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `${process.env.SYNC ? SYNC_SOURCE : ''} navigator.getBattery = () => Promise.resolve({ level: 0.9, charging: true, addEventListener() {}, removeEventListener() {} }); delete window.PressureObserver; ${process.env.WITHOUT ? process.env.WITHOUT.split(',').map((k) => `delete window.${k};`).join(' ') : ''} window.__sent = []; window.__ts = []; const w0 = WritableStreamDefaultWriter.prototype.write; WritableStreamDefaultWriter.prototype.write = function (f) { if (f && f.timestamp != null) window.__ts.push([f.timestamp / 1000, performance.now()]); return w0.call(this, f); }; const send0 = WebSocket.prototype.send; WebSocket.prototype.send = function (d) { if (typeof d !== "string") window.__sent.push(d); return send0.call(this, d); };` });
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    const go = async (p: string) => { await send('Page.navigate', { url: base + p }); await sleep(800); };
    const button = (label: string) => `(() => { const b = [...document.querySelectorAll('button')].filter(x => x.innerText.trim() === '${label}' && !x.disabled).pop(); if (!b) return false; b.click(); return true; })()`;
    await go('/');
    await ev(`localStorage.setItem('pcbs.app', JSON.stringify({ onboardingDone: true, language: 'en' })); localStorage.setItem('pcbs.stream', JSON.stringify({ serverUrl: 'rtmp://127.0.0.1:${rtmpPort}/live/', preset: '${PRESET}' })); true`);
    await go('/settings');
    await until(`document.body.innerText.includes('Restore')`, 'settings');
    const { root } = await send('DOM.getDocument');
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
    await send('DOM.setFileInputFiles', { nodeId, files: [backup] });
    await until(`document.body.innerText.includes('Restored')`, 'restore');
    await go('/stream-settings');
    await until(`!!document.querySelector('input[type=password]')`, 'key field');
    await ev(`document.querySelector('input[type=password]').focus()`);
    await send('Input.insertText', { text: 'test-key' });
    await ev(`[...document.querySelectorAll('button')].find(x => x.innerText.trim() === 'Save').click()`);
    await sleep(800);
    await go(`/studio/${engine.config.id}`);
    await until(`(() => { const b = [...document.querySelectorAll('button')]; b.find(x => x.innerText.trim() === 'Allow' && !x.disabled)?.click(); return b.some(x => x.innerText.trim() === 'GO LIVE'); })()`, 'studio');
    if (CPU > 1) await send('Emulation.setCPUThrottlingRate', { rate: CPU });
    listener = await rtmpListener(rtmpPort, flv);
    await until(button('GO LIVE'), 'go live');
    await until(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find(x => x.innerText.trim() === 'GO LIVE' && !x.disabled); if (!b) return false; b.click(); return true; })()`, 'ready');
    await until(`[...document.querySelectorAll('span')].some(s => s.innerText.trim() === 'LIVE')`, 'live', 60_000);
    const shot = async (name: string) => { if (process.env.SHOTS) { const { data } = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(process.env.SHOTS, `replay-${name}.png`), Buffer.from(data, 'base64')); } };
    if (process.env.REPLAY) await checkReplay({ ev, until, shot }); else await sleep((SECONDS + 4) * 1000);
    const diagnostics = await ev(`[...document.querySelectorAll('canvas')].find(c => c.broadcastDiagnostics)?.broadcastDiagnostics`);
    if (process.env.TIMES) console.log('frame times', await ev(`(() => { const h = (k) => { const o = {}; window.__ts.slice(-300).forEach((x, i, a) => { if (i) { const d = Math.floor((x[k] - a[i - 1][k]) / 10) * 10; o[d] = (o[d] || 0) + 1; } }); return JSON.stringify(o); }; return 'camera ' + h(0) + ' composited ' + h(1); })()`));
    if (process.env.KEEP_UPLINK) {
      const b64: string = await ev(`new Promise((res) => { const f = new FileReader(); f.onload = () => res(String(f.result).split(',')[1]); f.readAsDataURL(new Blob(window.__sent)); })`);
      fs.writeFileSync(process.env.KEEP_UPLINK, Buffer.from(b64, 'base64'));
    }
    await until(button('Stop broadcast'), 'stop'); await sleep(400); await until(button('Stop broadcast'), 'confirm stop');
    await exited(listener, 20_000);
    if (process.env.REPLAY) { console.log(playback(flv).join('\n')); return; }
    if (process.env.SYNC) { console.log(JSON.stringify({ label: process.env.LABEL ?? '', cpuSlowdown: CPU, ...syncOffset(flv) })); if (process.env.KEEP) fs.copyFileSync(flv, process.env.KEEP); return; }
    const report = { label: process.env.LABEL ?? '', cpuSlowdown: CPU, preset: PRESET, ...analyse(flv), appFps: diagnostics?.state?.fps, camera: diagnostics?.camera, reconnects: diagnostics?.state?.reconnects };
    console.log(JSON.stringify(report, null, 2));
    if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(report, null, 2));
    if (process.env.KEEP) fs.copyFileSync(flv, process.env.KEEP);
  } finally { ws?.close(); chrome.kill(); listener?.kill(); await gw.close(); }
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
