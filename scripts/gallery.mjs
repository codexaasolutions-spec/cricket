// Build a portable local review gallery. Broadcast fixtures are explicitly identified.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = path.join(root, 'docs', 'screenshots');
const previews = path.join(root, 'client', 'test-output', 'previews');
const graphics = path.join(shots, 'graphics');
fs.mkdirSync(graphics, { recursive: true });
for (const name of fs.readdirSync(previews).filter((n) => n.includes('broadcast_navy') && n.endsWith('.png'))) {
  fs.copyFileSync(path.join(previews, name), path.join(graphics, name));
}
const escape = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
const section = (title, dir, prefix = '') => `<h2>${title}</h2><div class="grid">${fs.readdirSync(dir).filter((n) => n.endsWith('.png')).sort().map((name) => `<figure><a href="${prefix}${escape(name)}"><img loading="lazy" src="${prefix}${escape(name)}" alt="${escape(name)}"></a><figcaption>${escape(name.replaceAll('-', ' ').replace('.png', ''))}</figcaption></figure>`).join('')}</div>`;
fs.writeFileSync(path.join(shots, 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pocket Cricket · visual review</title><style>body{margin:0;padding:32px;background:#080f1c;color:#eef3fa;font:14px system-ui}h1{font-size:28px}p{color:#a4b4c9;max-width:850px;line-height:1.7}h2{margin-top:48px;color:#d8b66d;font-size:18px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:20px}figure{margin:0;background:#101d30;padding:12px}img{display:block;width:100%;height:300px;object-fit:contain;object-position:top}figcaption{padding:12px 0;color:#a4b4c9}a{color:inherit}</style><h1>Pocket Cricket Broadcast Studio</h1><p>Original Pocket broadcast identity. Browser captures use deterministic match fixtures and Chrome's synthetic camera. These are visual and functional test evidence, not real cricket footage or proof of Facebook delivery. The outgoing-stream frame is decoded from video received by the local RTMP test server. Click any image for full resolution.</p>${section('Application · desktop and mobile', shots)}${section('Broadcast graphics · synthetic field and match fixtures', graphics, 'graphics/')}</html>`);
console.log(`Gallery: ${path.join(shots, 'index.html')}`);
