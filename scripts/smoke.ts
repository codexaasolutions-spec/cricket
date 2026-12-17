/*
 * End-to-end browser smoke test of the BUILT app in real (headless) Chrome with a fake camera/mic:
 *   onboarding → restore backup (IndexedDB) → score with the keyboard → reload (refresh recovery)
 *   → stream settings (encrypted key) → studio → pair a second "phone" (2nd tab) through the gateway
 *   relay and score from it → readiness check → GO LIVE through the gateway to a local RTMP server
 *   → verify the RTMP server really received H.264 + AAC → stop.
 *
 * Run from the project folder:  npm run build && npm run smoke      (CHROME_PATH=... to override the browser)
 */
import 'fake-indexeddb/auto';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { startServer } from '../server/src/server.js';
import type { Config } from '../server/src/config.js';
import { FFMPEG, freePort, inspect, rtmpListener, sleep, exited } from '../server/tests/helpers.js';
import { openAppDb } from '../client/src/data/db.js';
import { Repository } from '../client/src/data/repository.js';
import { DemoMatch, MatchEngine, MatchConfig } from '../client/src/core/scoring/index.js';
import { newDraft } from '../client/src/data/draft.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '..', 'client', 'dist');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pcbs-smoke-'));
const CHROME = process.env.CHROME_PATH ?? [
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((p) => fs.existsSync(p));

const shots = process.env.SCREENSHOT_DIR ?? path.resolve(here, '..', 'docs', 'screenshots');
const results: { step: string; ok: boolean; detail?: string }[] = [];
function pass(step: string, detail?: string) { results.push({ step, ok: true, detail }); console.log(`  ✓ ${step}${detail ? ` — ${detail}` : ''}`); }

/* ------------------------------------------------------------------ minimal CDP client */
class Cdp {
  private id = 0;
  private waiting = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>();
  private listeners = new Set<(m: any) => void>();
  constructor(private ws: WebSocket) {
    ws.on('message', (d) => {
      const m = JSON.parse(String(d));
      if (m.id != null && this.waiting.has(m.id)) {
        const w = this.waiting.get(m.id)!; this.waiting.delete(m.id);
        if (m.error) w.rej(new Error(`${m.error.message} ${m.error.data ?? ''}`)); else w.res(m.result);
      } else for (const l of this.listeners) l(m);
    });
  }
  static async connect(url: string) { const ws = new WebSocket(url, { perMessageDeflate: false }); await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); }); return new Cdp(ws); }
  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((res, rej) => this.waiting.set(id, { res, rej }));
  }
  on(f: (m: any) => void) { this.listeners.add(f); }
  close() { this.ws.close(); }
}

class Page {
  errors: string[] = [];
  constructor(private cdp: Cdp, private sid: string, readonly name: string) {
    cdp.on((m) => {
      if (m.sessionId !== sid) return;
      if (m.method === 'Runtime.exceptionThrown') this.errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') this.errors.push(m.params.args.map((a: any) => a.value ?? a.description).join(' '));
    });
  }
  static async open(cdp: Cdp, url: string, name: string) {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const p = new Page(cdp, sessionId, name);
    await p.send('Runtime.enable'); await p.send('Page.enable');
    // The host machine's real battery must not decide the result: report a charging battery.
    await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `navigator.getBattery = () => Promise.resolve({ level: 0.9, charging: true, addEventListener() {}, removeEventListener() {} });` });
    await p.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await p.goto(url);
    return p;
  }
  send(method: string, params: Record<string, unknown> = {}) { return this.cdp.send(method, params, this.sid); }
  async goto(url: string) { await this.send('Page.navigate', { url }); await sleep(600); }
  async eval<T = any>(expr: string): Promise<T> {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`${this.name}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value as T;
  }
  async waitFor<T>(expr: string, what: string, timeoutMs = 20_000): Promise<T> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      let v: T | null = null;
      try { v = await this.eval<T>(expr); } catch { v = null; }
      if (v) return v;
      if (Date.now() > end) throw new Error(`${this.name}: timed out waiting for ${what}. Page text: ${(await this.eval<string>('(document.querySelector("[role=dialog]") || document.body).innerText').catch(() => '')).slice(0, 1500)}`);
      await sleep(150);
    }
  }
  text() { return this.eval<string>('document.body ? document.body.innerText : ""').catch(() => ''); }
  waitText(s: string, timeoutMs?: number) { return this.waitFor<boolean>(`document.body.innerText.includes(${JSON.stringify(s)})`, `"${s}"`, timeoutMs); }
  /** Clicks the last enabled button/link with exactly this text (dialogs render after the page). */
  async click(label: string, timeoutMs?: number, which: 'first' | 'last' = 'last') {
    await this.waitFor<boolean>(`(() => { const b = [...document.querySelectorAll('button,a,label')].filter(e => e.innerText.trim() === ${JSON.stringify(label)} && !e.disabled); if (!b.length) return false; b[${which === 'first' ? '0' : 'b.length - 1'}].click(); return true; })()`, `button "${label}"`, timeoutMs);
    await sleep(250);
  }
  async type(selector: string, text: string, index = 0) {
    await this.waitFor<boolean>(`(() => { const e = document.querySelectorAll(${JSON.stringify(selector)})[${index}]; if (!e) return false; e.focus(); e.select && e.select(); return true; })()`, selector);
    await this.send('Input.insertText', { text });
    await sleep(150);
  }
  async key(k: string) {
    const code = /^\d$/.test(k) ? `Digit${k}` : `Key${k.toUpperCase()}`;
    await this.eval('document.activeElement && document.activeElement.blur && document.activeElement.blur()');
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, text: k, windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0) });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0) });
    await sleep(300);
  }
  async shot(name: string, width = 1280, height = 800, mobile = false) {
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    await sleep(500);
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(shots, { recursive: true });
    fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64'));
  }
  eventCount(matchId: string) {
    return this.eval<number>(`new Promise((res, rej) => { const r = indexedDB.open('pocket_cricket'); r.onerror = () => rej(r.error); r.onsuccess = () => { const db = r.result; const q = db.transaction('match_events').objectStore('match_events').index('matchId').count(${JSON.stringify(matchId)}); q.onsuccess = () => { res(q.result); db.close(); }; }; })`);
  }
}

/* ------------------------------------------------------------------ the test */
async function main() {
  if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('Build the client first: npm run build -w client');
  if (!CHROME) throw new Error('Chrome/Chromium not found; set CHROME_PATH');

  // Backup with two teams and a match in progress (second innings, waiting for a ball).
  let engine: MatchEngine | null = null;
  for (let n = 20; n < 80 && !engine; n++) {
    const e = DemoMatch.play(7, DemoMatch.config(), n);
    if (e.state.status === 'IN_PROGRESS' && e.state.pending === 'NONE') engine = e;
  }
  if (!engine) throw new Error('could not prepare a demo match');
  const repo = new Repository(await openAppDb('smoke'));
  for (const team of [engine.config.teamA, engine.config.teamB]) {
    await repo.saveTeam({ id: team.id, name: team.name, shortName: team.shortName, primaryColor: team.primaryColor, secondaryColor: team.secondaryColor, logoPath: null, createdAt: 1 },
      team.players.map((p, i) => ({ id: p.id, teamId: team.id, name: p.name, jersey: p.jersey, role: p.role, battingStyle: '', bowlingStyle: '', photoPath: null, isCaptain: p.isCaptain, isWicketKeeper: p.isWicketKeeper, orderIndex: i })));
  }
  await repo.createMatch(engine.config, engine.getEvents());
  const completed = DemoMatch.play(7, new MatchConfig({ ...DemoMatch.config(), id: 'visual-result' }));
  if (completed.state.status !== 'COMPLETED') throw new Error('Result screenshot fixture did not finish');
  await repo.createMatch(completed.config, completed.getEvents());
  await repo.saveDraft(newDraft({ id: 'visual-draft', title: engine.config.title, tournament: engine.config.tournament,
    venue: engine.config.venue, teamAId: engine.config.teamA.id, teamBId: engine.config.teamB.id,
    xiA: engine.config.teamA.players.map((p) => p.id), xiB: engine.config.teamB.players.map((p) => p.id),
    tossWinnerId: engine.config.teamB.id, tossDecision: 'BOWL' }));
  const backupFile = path.join(work, 'backup.json');
  fs.writeFileSync(backupFile, await repo.exportBackup(false));
  const matchId = engine.config.id;
  const initialEvents = engine.getEvents().length;

  // Gateway (serves the built PWA) + an RTMP server standing in for Facebook.
  const cfg: Config = {
    host: '127.0.0.1', port: await freePort(), httpsMode: 'off', tlsCertFile: null, tlsKeyFile: null, dataDir: path.join(work, 'data'), staticDir: dist,
    accessCode: null, allowedRtmpHosts: [], allowedOrigins: [], maxStreams: 2, maxRooms: 50, maxControllersPerRoom: 4, trustProxy: false,
    ffmpegPath: FFMPEG, videoEncoder: 'libx264', x264Preset: 'ultrafast',
  };
  const gw = await startServer(cfg, null);
  const base = `http://localhost:${gw.port}`; // localhost is a secure context: camera + WebCrypto work
  const rtmpPort = await freePort();
  const flv = path.join(work, 'received.flv');
  let listener: ChildProcess | null = null;

  const profile = path.join(work, 'chrome');
  const chrome = spawn(CHROME, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', 'about:blank',
  ], { stdio: 'ignore' });
  let cdp: Cdp | null = null;
  const pages: Page[] = [];
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    const end = Date.now() + 20_000;
    while (!fs.existsSync(portFile) || fs.readFileSync(portFile, 'utf8').split('\n').length < 2) { if (Date.now() > end) throw new Error('Chrome did not start'); await sleep(100); }
    const [port, wsPath] = fs.readFileSync(portFile, 'utf8').split('\n');
    cdp = await Cdp.connect(`ws://127.0.0.1:${port.trim()}${wsPath.trim()}`);
    const version = await cdp.send('Browser.getVersion');
    console.log(`\nSmoke test in ${version.product} against ${base}\n`);

    const host = await Page.open(cdp, `${base}/`, 'camera phone');
    pages.push(host);
    await host.shot('onboarding-desktop');
    await host.shot('onboarding-mobile', 390, 844, true);
    await host.click('Skip');
    await host.waitText('Settings');
    pass('onboarding → home');

    const manifest = await host.eval<string>(`fetch('/manifest.webmanifest').then(r => r.json()).then(j => j.name)`);
    const swOk = await host.waitFor<boolean>(`navigator.serviceWorker.getRegistration().then(r => !!(r && (r.active || r.installing || r.waiting)))`, 'service worker', 15_000);
    pass('PWA manifest + service worker', `${manifest}; sw registered=${swOk}`);

    await host.goto(`${base}/settings`);
    await host.waitText('Restore');
    const { root } = await host.send('DOM.getDocument', {});
    const { nodeId } = await host.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
    await host.send('DOM.setFileInputFiles', { nodeId, files: [backupFile] });
    await host.waitText('Restored 3 matches.');
    if ((await host.eventCount(matchId)) !== initialEvents) throw new Error('backup events not restored');
    pass('backup restore into IndexedDB', `${initialEvents} events`);

    await host.goto(`${base}/match/${matchId}`);
    await host.waitText(engine.config.title);
    await host.key('4');
    await host.key('1');
    await sleep(800);
    const afterScore = await host.eventCount(matchId);
    if (afterScore !== initialEvents + 2) throw new Error(`expected ${initialEvents + 2} events after scoring, got ${afterScore}`);
    await host.goto(`${base}/match/${matchId}`);
    await host.waitText(engine.config.title);
    if ((await host.eventCount(matchId)) !== afterScore) throw new Error('events lost after reload');
    await host.shot('match-hub-desktop');
    await host.shot('match-hub-mobile', 390, 844, true);
    await host.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    pass('keyboard scoring persisted and survives reload', `${afterScore} events`);

    // Stream destination = the local RTMP server; the key is typed into the UI and stored encrypted.
    await host.eval(`localStorage.setItem('pcbs.stream', JSON.stringify({ ...JSON.parse(localStorage.getItem('pcbs.stream') || '{}'), serverUrl: 'rtmp://127.0.0.1:${rtmpPort}/live/', preset: 'LOW_480' }))`);
    await host.goto(`${base}/stream-settings`);
    await host.waitText('Stream key');
    await host.type('input[type=password]', 'test-key');
    await host.click('Save', undefined, 'first');
    await host.waitFor<boolean>(`[...document.querySelectorAll('[role=status]')].some(e => e.innerText.trim() === 'Saved')`, 'stream key saved');
    const secureKeys = await host.eval<string[]>(`new Promise(res => { const r = indexedDB.open('pocket_cricket'); r.onsuccess = () => { const q = r.result.transaction('secure').objectStore('secure').getAllKeys(); q.onsuccess = () => res(q.result); }; })`);
    if (!secureKeys.includes('facebook_stream_key')) throw new Error('stream key was not stored');
    const plain = await host.eval<boolean>(`new Promise(res => { const r = indexedDB.open('pocket_cricket'); r.onsuccess = () => { const q = r.result.transaction('secure').objectStore('secure').getAll(); q.onsuccess = () => res(JSON.stringify(q.result).includes('test-key')); }; })`);
    const ls = await host.eval<string>('JSON.stringify(localStorage)');
    if (plain || ls.includes('test-key')) throw new Error('stream key stored in plain text');
    pass('stream key saved encrypted (not in localStorage/plain IndexedDB)');

    await host.goto(`${base}/studio/${matchId}`);
    await host.waitFor<boolean>(`(() => { const b = [...document.querySelectorAll('button')]; const a = b.find(x => x.innerText.trim() === 'Allow'); if (a) a.click(); return b.some(x => x.innerText.trim() === 'GO LIVE'); })()`, 'studio camera', 30_000);
    const drawn = await host.waitFor<boolean>(`(() => { const c = document.querySelector('canvas'); if (!c || !c.width) return false; const x = document.createElement('canvas'); x.width = 64; x.height = 36; const g = x.getContext('2d'); g.drawImage(c, 0, 0, 64, 36); const d = g.getImageData(0, 0, 64, 36).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i+1] + d[i+2]; return s > 64 * 36 * 30; })()`, 'camera frames on the output canvas', 15_000);
    pass('studio: fake camera composited on the output canvas', `non-black=${drawn}`);

    // Two-phone pairing through the gateway relay, using the manual room + code shown on screen.
    await host.click('Pair scorer phone');
    const manual = await host.waitFor<string>(`(() => { const m = /Manual: room (\\w+)\\s+code (\\w+)/.exec(document.body.innerText); return m ? m[1] + ' ' + m[2] : ''; })()`, 'pairing code', 20_000);
    const [room, code] = manual.split(' ');
    const ctl = await Page.open(cdp, `${base}/controller`, 'scorer phone');
    pages.push(ctl);
    await ctl.click('Enter code');
    await ctl.type('input', room, 0);
    await ctl.type('input', code, 1);
    await ctl.click('Connect');
    await ctl.waitText('Connected to camera phone', 30_000);
    await ctl.waitText('CRR', 15_000);
    const before = await host.eventCount(matchId);
    await ctl.key('2');
    const end2 = Date.now() + 15_000;
    while ((await host.eventCount(matchId)) !== before + 1) { if (Date.now() > end2) throw new Error('remote ball not applied on the camera phone'); await sleep(200); }
    await ctl.shot('scorer-phone-mobile', 390, 844, true);
    pass('scorer phone paired via relay; remote ball applied exactly once on the camera phone', `room ${room}`);
    await ctl.goto(`${base}/controller`);
    await ctl.waitText('Connected to camera phone', 30000);
    await ctl.waitText('Synced version', 15000);
    pass('scorer refresh restores pairing and synchronized revision');
    await host.click('Close');

    // Readiness → GO LIVE → the RTMP server must actually receive the stream.
    listener = await rtmpListener(rtmpPort, flv);
    await host.click('GO LIVE');
    await host.waitText('Broadcast readiness check');
    await host.waitText('Streaming gateway', 20_000);
    await host.waitFor<boolean>(`(() => { const b = [...document.querySelectorAll('[role=dialog] button')].find(x => x.innerText.trim() === 'GO LIVE'); if (!b || b.disabled) return false; b.click(); return true; })()`, 'readiness GO LIVE enabled', 30_000);
    await host.waitFor<boolean>(`[...document.querySelectorAll('span')].some(s => s.innerText.trim() === 'LIVE')`, 'LIVE state', 45_000);
    await sleep(2500);
    await host.shot('studio-live-desktop');
    pass('GO LIVE → gateway reported LIVE (after the RTMP server accepted)');
    // Exercise scoring while the actual video encoder/uplink is active, not only in preview.
    const liveEvents = await host.eventCount(matchId);
    const versionBeforeLiveBall = await host.eval<number>(`[...document.querySelectorAll('canvas')].find(c => c.broadcastDiagnostics).broadcastDiagnostics.graphics.version`);
    await ctl.key('1');
    const liveUpdateDeadline = Date.now() + 15000;
    while ((await host.eventCount(matchId)) !== liveEvents + 1) {
      if (Date.now() > liveUpdateDeadline) throw new Error('Scoring update did not commit while streaming');
      await sleep(50);
    }
    await host.waitFor<boolean>(`[...document.querySelectorAll('canvas')].find(c => c.broadcastDiagnostics).broadcastDiagnostics.graphics.version > ${versionBeforeLiveBall}`, 'program graphics updated during LIVE');
    pass('remote scoring commits and invalidates program graphics during the real live video stream');
    await host.send('Performance.enable');
    const metricStart = await host.send('Performance.getMetrics');
    const diagnosticsExpression = `([...document.querySelectorAll('canvas')].find(c => c.broadcastDiagnostics) || {}).broadcastDiagnostics`;
    const graphicsBefore = await host.eval(diagnosticsExpression);
    await sleep(35000);
    const metricEnd = await host.send('Performance.getMetrics');
    const graphicsAfter = await host.eval(diagnosticsExpression);
    const metric = (result: any, name: string) => result.metrics.find((m: any) => m.name === name)?.value ?? null;
    const browserReport = { label: 'Real headless Chrome, synthetic camera, localhost RTMP receiver; no real phone/GPU measurement',
      windowSeconds: 35, before: graphicsBefore, after: graphicsAfter,
      rendererTaskSeconds: metric(metricEnd, 'TaskDuration') - metric(metricStart, 'TaskDuration'),
      heapBeforeBytes: metric(metricStart, 'JSHeapUsedSize'), heapAfterBytes: metric(metricEnd, 'JSHeapUsedSize'), at: new Date().toISOString() };
    const performanceDir = path.join(here, '..', 'docs', 'performance'); fs.mkdirSync(performanceDir, { recursive: true });
    fs.writeFileSync(path.join(performanceDir, 'browser-render.json'), JSON.stringify(browserReport, null, 2));
    if (!graphicsAfter || graphicsAfter.graphics.cacheHits <= graphicsBefore.graphics.cacheHits) throw new Error('Static overlay cache was not used in the browser');
    if (graphicsAfter.state.reconnects !== 0) throw new Error('A healthy live stream reconnected during the keepalive test');
    if (graphicsAfter.state.fps < 25 * .7) throw new Error(`Render cadence regressed: ${graphicsAfter.state.fps} fps for the 25 fps test preset`);
    pass('35-second browser live run crosses keepalive sweeps without reconnecting and reuses static graphics', `${graphicsAfter.state.fps.toFixed(1)} rendered fps`);
    await host.click('Stop broadcast');
    await host.click('Stop broadcast');
    await exited(listener, 20_000);
    const info = inspect(flv);
    if (!/Video: h264/.test(info.info) || !/Audio: aac/.test(info.info)) throw new Error(`RTMP server got unexpected media:\n${info.info}`);
    if (info.frames < 100) throw new Error(`only ${info.frames} video frames received`);
    pass('RTMP server received the composited broadcast', `H.264 + AAC, ${info.frames} frames, decode errors: ${info.errors ? 'yes' : 'none'}`);
    // Inspect the received encoded video, not a DOM layer or a separate graphics preview.
    fs.mkdirSync(shots, { recursive: true });
    const frame = path.join(shots, 'outgoing-stream-frame.png');
    const decoded = spawnSync(FFMPEG, ['-y', '-ss', '5', '-i', flv, '-frames:v', '1', frame], { windowsHide: true });
    if (decoded.status !== 0 || !fs.existsSync(frame)) throw new Error('Could not decode outgoing stream frame');
    const pixels = spawnSync(FFMPEG, ['-ss', '5', '-i', flv, '-frames:v', '1', '-vf', 'crop=iw:ih*0.14:0:ih*0.82', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    if (pixels.status !== 0 || !pixels.stdout.length) throw new Error('Could not inspect received scorebar pixels');
    let navy = 0;
    for (let i = 0; i + 2 < pixels.stdout.length; i += 3) {
      const [r, g, b] = [pixels.stdout[i], pixels.stdout[i + 1], pixels.stdout[i + 2]];
      if (r < 45 && g > r + 4 && b > g + 8 && b < 95) navy++;
    }
    if (navy < 1500) throw new Error(`Received video is missing expected navy scorebar pixels (${navy})`);
    pass('received video contains rendered broadcast scorebar', `${navy} navy pixels in scorebar region; decoded frame saved`);

    // Other screens (visual check) incl. Urdu / RTL.
    for (const [name, route] of [
      ['teams', '/teams'], ['players', '/players'], ['team-editor', '/team/new'],
      ['create-match', '/wizard?draft=visual-draft'], ['playing-xi', '/wizard?draft=visual-draft&step=3'], ['toss', '/wizard?draft=visual-draft&step=4'],
      ['stream-settings', '/stream-settings'], ['pairing-controller', '/controller'],
      ['ai-controls', '/ai'], ['history', '/history'], ['settings', '/settings'], ['help', '/help'],
    ]) {
      await host.goto(`${base}${route}`);
      await host.shot(`${name}-desktop`, 1280, 800);
      await host.shot(`${name}-mobile`, 390, 844, true);
      const overflow = await host.eval<boolean>('document.documentElement.scrollWidth > window.innerWidth + 1');
      if (overflow) throw new Error(`Horizontal page overflow on ${name} at 390px`);
    }
    await host.goto(`${base}/match/${matchId}`);
    await host.click('Scorecard');
    await host.shot('scorecard-desktop', 1280, 800);
    await host.shot('scorecard-mobile', 390, 844, true);
    await host.goto(`${base}/match/visual-result`);
    await host.shot('match-result-desktop', 1280, 800);
    await host.shot('match-result-mobile', 390, 844, true);
    pass('major screen gallery captured at desktop and mobile sizes');
    await host.goto(`${base}/`); await host.waitText('Settings'); await host.shot('home-desktop'); await host.shot('home-mobile', 390, 844, true);
    await host.goto(`${base}/graphics`); await host.waitText('Apply'); await sleep(1500); await host.shot('graphics-studio-desktop', 1280, 800);
    await host.eval(`localStorage.setItem('pcbs.app', JSON.stringify({ ...JSON.parse(localStorage.getItem('pcbs.app') || '{}'), language: 'ur' }))`);
    await host.goto(`${base}/`); await host.waitFor<boolean>(`document.documentElement.dir === 'rtl'`, 'RTL'); await host.shot('home-urdu-mobile', 390, 844, true);
    await host.goto(`${base}/match/${matchId}`); await sleep(1000); await host.shot('match-hub-urdu-mobile', 390, 844, true);
    pass('Urdu switches the document to RTL', `screenshots in ${shots}`);

    const errors = pages.flatMap((p) => p.errors.map((e) => `[${p.name}] ${e}`)).filter((e) => !/favicon/i.test(e));
    if (errors.length) console.log(`\n  Browser console errors:\n    ${errors.join('\n    ')}`);
    else pass('no uncaught exceptions or console errors');
  } finally {
    cdp?.close();
    chrome.kill();
    listener?.kill();
    await gw.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} smoke steps passed\n`);
  fs.writeFileSync(path.join(here, '..', 'test-results-smoke.json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(`\n  ✗ ${(e as Error).message}\n`); process.exit(1); });
