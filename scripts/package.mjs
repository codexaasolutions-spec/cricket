// Creates the delivery ZIP of the project (source, docs, built PWA + gateway) without node_modules or secrets.
// Usage: node scripts/package.mjs [output.zip]      (dependency-free ZIP writer, works on every OS)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'client', 'package.json'), 'utf8')).version;
const out = path.resolve(process.argv[2] ?? path.join(root, '..', `Pocket-Cricket-Broadcast-Studio-Web-${version}.zip`));
const EXCLUDE_DIRS = new Set(['node_modules', 'test-output', '.git']);
const EXCLUDE_PATHS = new Set([path.join(root, 'server', 'data')]);
const EXCLUDE_FILES = [/^\.env$/, /\.zip$/, /^test-results-smoke\.json$/, /\.log$/];

const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (!EXCLUDE_DIRS.has(e.name) && !EXCLUDE_PATHS.has(full)) walk(full); }
    else if (e.isFile() && !EXCLUDE_FILES.some((r) => r.test(e.name))) files.push(full);
  }
})(root);

const table = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (buf) => { let c = -1; for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function dosTime(d) {
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}

const chunks = [];
const central = [];
let offset = 0;
for (const f of files) {
  const name = Buffer.from(`Pocket-Cricket-Broadcast-Studio/${path.relative(root, f).split(path.sep).join('/')}`, 'utf8');
  const data = fs.readFileSync(f);
  const deflated = zlib.deflateRawSync(data, { level: 9 });
  const store = deflated.length >= data.length;
  const body = store ? data : deflated;
  const crc = crc32(data);
  const { time, date } = dosTime(fs.statSync(f).mtime);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(store ? 0 : 8, 8);
  local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
  chunks.push(local, name, body);
  const c = Buffer.alloc(46);
  c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(store ? 0 : 8, 10);
  c.writeUInt16LE(time, 12); c.writeUInt16LE(date, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24);
  c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
  central.push(c, name);
  offset += local.length + name.length + body.length;
}
const cd = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
fs.writeFileSync(out, Buffer.concat([...chunks, cd, end]));
console.log(`${out}\n${files.length} files, ${(fs.statSync(out).size / 1048576).toFixed(1)} MB`);
