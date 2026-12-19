/*
 * Opens the bowling action check in real Chrome with a given video, lets it find the arm by itself and prints the result.
 *   npx tsx scripts/bowling-action-e2e.ts side.mp4 [front.mp4]      (after npm run build; SHOT=file.png for a screenshot)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { startServer } from '../server/src/server.js';
import { FFMPEG, freePort, sleep } from '../server/tests/helpers.js';

const CHROME = process.env.CHROME_PATH ?? ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => fs.existsSync(p))!;
const videos = process.argv.slice(2).map((v) => path.resolve(v));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pcbs-arm-'));
async function main() {
const gw = await startServer({ host: '127.0.0.1', port: await freePort(), httpsMode: 'off', tlsCertFile: null, tlsKeyFile: null, dataDir: path.join(work, 'data'), staticDir: path.resolve('client/dist'), accessCode: null, allowedRtmpHosts: [],
  allowedOrigins: [], maxStreams: 1, maxRooms: 1, maxControllersPerRoom: 1, trustProxy: false, ffmpegPath: FFMPEG, videoEncoder: 'libx264', x264Preset: 'veryfast' }, null);
const profile = path.join(work, 'chrome');
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let code = 0;
try {
  const portFile = path.join(profile, 'DevToolsActivePort');
  while (!fs.existsSync(portFile) || fs.readFileSync(portFile, 'utf8').split('\n').length < 2) await sleep(100);
  const [port, wsPath] = fs.readFileSync(portFile, 'utf8').split('\n');
  const ws = new WebSocket(`ws://127.0.0.1:${port.trim()}${wsPath.trim()}`, { perMessageDeflate: false });
  await new Promise((r) => ws.once('open', r));
  let id = 0; const waiting = new Map<number, (m: any) => void>();
  ws.on('message', (d) => { const m = JSON.parse(String(d)); waiting.get(m.id)?.(m); waiting.delete(m.id); if (m.method === 'Runtime.exceptionThrown' || m.method === 'Log.entryAdded') console.log('page:', JSON.stringify(m.params).slice(0, 400)); });
  const call = (method: string, params: object = {}, sessionId?: string) => new Promise<any>((res, rej) => { waiting.set(++id, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result))); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
  const send = (m: string, p: object = {}) => call(m, p, sessionId);
  const ev = async (expression: string) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value; };
  const until = async (e: string, what: string, ms = 20_000) => { const end = Date.now() + ms; for (;;) { const v = await ev(e).catch(() => null); if (v) return v; if (Date.now() > end) throw new Error(`Timed out: ${what}\n${await ev('document.body.innerText')}`); await sleep(150); } };
  const click = (label: string) => until(`(() => { const b = [...document.querySelectorAll('button')].filter(b => b.innerText.trim().startsWith('${label}') && !b.disabled)[0]; if (!b) return false; b.click(); return true; })()`, label);
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 2200, deviceScaleFactor: 1, mobile: false });
  const base = `http://localhost:${gw.port}`;
  await send('Page.navigate', { url: base }); await sleep(1000);
  await ev(`localStorage.setItem('pcbs.app', JSON.stringify({ onboardingDone: true, language: 'en' })); true`);
  await send('Page.navigate', { url: `${base}/bowling-action` });
  const setRange = (label: string, value: string) => `(() => { const e = [...document.querySelectorAll('input[aria-label="${label}"]')].pop(); if (!e) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ${value}); e.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;
  for (const [n, file] of videos.entries()) {
    await until(`document.querySelectorAll('input[type=file]').length >= 1`, 'screen');
    const { root } = await send('DOM.getDocument');
    const { nodeIds } = await send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: 'input[type=file]' });
    await send('DOM.setFileInputFiles', { nodeId: nodeIds[0 + (n > 0 ? nodeIds.length - 1 : 0)], files: [file] });
    await until(setRange('video position', '0'), 'video'); await click('Start');
    await until(setRange('video position', 'e.max'), 'video'); await click('End');
    const t0 = Date.now(); await click('Find the arm');
    await until(`document.querySelectorAll('input[aria-label="picture"]').length > ${n}`, 'arm found', 180_000);
    console.log(`arm found after ${((Date.now() - t0) / 1000).toFixed(1)} s in ${await ev(`[...document.querySelectorAll('input[aria-label="picture"]')].pop().max`)} pictures`);
    // The screen opens at the guessed horizontal moment; the highest hand is the guessed release.
    const last = (label: string) => until(`(() => { const b = [...document.querySelectorAll('button')].filter(b => b.innerText.startsWith('${label}')).pop(); if (!b) return false; b.click(); return true; })()`, label);
    await last('Upper arm is horizontal'); await sleep(200);
    if (process.env.RELEASE) { await until(setRange('picture', process.env.RELEASE), 'picture'); await sleep(200); }
    await last('Ball leaves the hand'); await sleep(300);
  }
  await until(`!!document.querySelector('[data-verdict]')`, 'result');
  console.log(await ev(`(() => { const r = document.querySelector('[data-verdict]'); return r.dataset.verdict + ' ' + r.dataset.extension + ' | ' + r.innerText.replace(/\\s+/g, ' '); })()`));
  if (process.env.SHOT) { const { data } = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(process.env.SHOT, Buffer.from(data, 'base64')); }
  ws.close();
} catch (e) { console.error(e); code = 1; } finally { chrome.kill(); await gw.close(); }
process.exit(code);
}
void main();
