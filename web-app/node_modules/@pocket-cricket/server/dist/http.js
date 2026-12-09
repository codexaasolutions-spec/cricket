// Static hosting of the built PWA + JSON API. Security headers on every response.
import fs from 'node:fs';
import path from 'node:path';
import { hostAllowed } from './config.js';
import { forgetSecret, log, registerSecret } from './log.js';
import { clientIp, codeMatches, lanAddresses, originAllowed } from './net.js';
import { RateLimiter } from './rateLimit.js';
import { probeRtmp, RtmpError } from './rtmp/connection.js';
import { RtmpUrl } from './rtmp/url.js';
import { activeIngests } from './ingest.js';
export const VERSION = '1.0.0';
const MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
    '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
    '.wasm': 'application/wasm', '.map': 'application/json',
};
export function securityHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(), payment=()');
    res.setHeader('Content-Security-Policy', [
        "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
        "media-src 'self' blob:", "font-src 'self' data:", "connect-src 'self' ws: wss:", "worker-src 'self' blob:",
        "manifest-src 'self'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", "object-src 'none'",
    ].join('; '));
    res.setHeader('Strict-Transport-Security', 'max-age=15552000');
}
function json(res, status, body) {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(body));
}
async function readJson(req, limit = 16 * 1024) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', (c) => { size += c.length; if (size > limit) {
            reject(new Error('Body too large'));
            req.destroy();
        }
        else
            chunks.push(c); });
        req.on('end', () => { try {
            const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
            resolve(v && typeof v === 'object' ? v : {});
        }
        catch {
            reject(new Error('Malformed JSON'));
        } });
        req.on('error', reject);
    });
}
export function createHandler(cfg) {
    const probeLimiter = new RateLimiter(8, 60_000);
    const uploadLimiter = new RateLimiter(12, 60_000);
    const staticRoot = cfg.staticDir;
    return async (req, res) => {
        securityHeaders(res);
        const url = new URL(req.url ?? '/', 'http://localhost');
        const ip = clientIp(req, cfg);
        try {
            // CORS only for app origins listed in ALLOWED_ORIGINS (when the PWA is hosted somewhere else).
            const origin = req.headers.origin;
            if (url.pathname.startsWith('/api/') && origin && cfg.allowedOrigins.includes(origin)) {
                res.setHeader('Access-Control-Allow-Origin', origin);
                res.setHeader('Vary', 'Origin');
                if (req.method === 'OPTIONS') {
                    res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
                    res.setHeader('Access-Control-Allow-Headers', 'content-type');
                    res.setHeader('Access-Control-Max-Age', '600');
                    res.statusCode = 204;
                    return res.end();
                }
            }
            if (url.pathname === '/api/health' && req.method === 'GET') {
                return json(res, 200, { ok: true, version: VERSION, ffmpeg: !!cfg.ffmpegPath, accessCodeRequired: !!cfg.accessCode, activeStreams: activeIngests.size, maxStreams: cfg.maxStreams, time: Date.now() });
            }
            if (url.pathname === '/api/lan' && req.method === 'GET') {
                return json(res, 200, { addresses: lanAddresses(), port: cfg.port, https: cfg.httpsMode !== 'off' });
            }
            if (url.pathname === '/api/probe') {
                if (req.method !== 'POST')
                    return json(res, 405, { ok: false, message: 'Method not allowed' });
                if (!originAllowed(req, cfg))
                    return json(res, 403, { ok: false, message: 'Origin not allowed' });
                if (!probeLimiter.allow(ip))
                    return json(res, 429, { ok: false, message: 'Too many tests. Wait a minute.', retryable: true });
                const body = await readJson(req);
                if (!codeMatches(cfg, body.accessCode))
                    return json(res, 401, { ok: false, message: 'Gateway access code is wrong.', retryable: false });
                let u;
                try {
                    u = RtmpUrl.parse(String(body.serverUrl ?? ''), String(body.streamKey ?? ''));
                }
                catch (e) {
                    return json(res, 400, { ok: false, message: e.message, retryable: false });
                }
                if (!hostAllowed(cfg, u.host))
                    return json(res, 403, { ok: false, message: `This gateway does not allow streaming to ${u.host}.`, retryable: false });
                registerSecret(u.streamKey);
                try {
                    const ms = await probeRtmp(u, { timeoutMs: 12_000 });
                    log.info('probe ok', { ip, dest: u.toString(), ms });
                    return json(res, 200, { ok: true, ms });
                }
                catch (e) {
                    const err = e instanceof RtmpError ? e : new RtmpError(String(e), true);
                    log.info('probe failed', { ip, dest: u.toString(), message: err.userMessage });
                    return json(res, 200, { ok: false, message: err.userMessage, retryable: err.retryable });
                }
                finally {
                    forgetSecret(u.streamKey);
                }
            }
            if (url.pathname === '/api/upload-test') {
                // Readiness check: measures real upload speed from the camera phone. The body is counted and discarded.
                if (req.method !== 'POST')
                    return json(res, 405, { ok: false, message: 'Method not allowed' });
                if (!originAllowed(req, cfg))
                    return json(res, 403, { ok: false, message: 'Origin not allowed' });
                if (!uploadLimiter.allow(ip))
                    return json(res, 429, { ok: false, message: 'Too many tests. Wait a minute.' });
                const limit = 4 * 1024 * 1024;
                const bytes = await new Promise((resolve, reject) => {
                    let n = 0;
                    req.on('data', (c) => { n += c.length; if (n > limit) {
                        reject(new Error('Body too large'));
                        req.destroy();
                    } });
                    req.on('end', () => resolve(n));
                    req.on('error', reject);
                }).catch(() => -1);
                if (bytes < 0)
                    return json(res, 413, { ok: false, message: 'Body too large' });
                return json(res, 200, { ok: true, bytes });
            }
            if (url.pathname.startsWith('/api/'))
                return json(res, 404, { ok: false, message: 'Not found' });
            if (req.method !== 'GET' && req.method !== 'HEAD') {
                res.statusCode = 405;
                return res.end();
            }
            return serveStatic(staticRoot, url.pathname, req, res);
        }
        catch (e) {
            log.error('request failed', { path: url.pathname, err: String(e.message) });
            if (!res.headersSent)
                json(res, 500, { ok: false, message: 'Internal error' });
        }
    };
}
function serveStatic(root, pathname, req, res) {
    let rel;
    try {
        rel = decodeURIComponent(pathname);
    }
    catch {
        res.statusCode = 400;
        return res.end();
    }
    const file = path.normalize(path.join(root, rel));
    if (!file.startsWith(path.normalize(root))) {
        res.statusCode = 403;
        return res.end();
    }
    let target = file;
    let stat = null;
    try {
        stat = fs.statSync(target);
        if (stat.isDirectory()) {
            target = path.join(target, 'index.html');
            stat = fs.statSync(target);
        }
    }
    catch {
        stat = null;
    }
    if (!stat) {
        // SPA fallback for navigations; real 404 for missing assets.
        if (path.extname(rel)) {
            res.statusCode = 404;
            return res.end('Not found');
        }
        target = path.join(root, 'index.html');
        try {
            stat = fs.statSync(target);
        }
        catch {
            res.statusCode = 503;
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            return res.end('The web app has not been built yet. Run "npm run build" in web-app/.');
        }
    }
    const ext = path.extname(target).toLowerCase();
    res.setHeader('Content-Type', MIME[ext] ?? 'application/octet-stream');
    const base = path.basename(target);
    if (base === 'index.html' || base === 'sw.js' || base.startsWith('workbox-') || ext === '.webmanifest')
        res.setHeader('Cache-Control', 'no-cache');
    else if (target.includes(`${path.sep}assets${path.sep}`))
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    else
        res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Content-Length', String(stat.size));
    if (req.method === 'HEAD')
        return res.end();
    fs.createReadStream(target).pipe(res);
}
//# sourceMappingURL=http.js.map