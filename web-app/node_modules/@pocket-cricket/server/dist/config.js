// Gateway configuration from environment variables (see .env.example). No secrets are hard-coded.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
/** Loads KEY=VALUE lines from a .env file (web-app/.env or server/.env). Real environment variables win. */
export function loadDotEnv(files = [path.join(here, '..', '..', '.env'), path.join(here, '..', '.env')]) {
    for (const f of files) {
        let text;
        try {
            text = fs.readFileSync(f, 'utf8');
        }
        catch {
            continue;
        }
        for (const line of text.split(/\r?\n/)) {
            const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
            if (!m || line.trim().startsWith('#'))
                continue;
            const v = m[2].replace(/^(['"])(.*)\1$/, '$2');
            if (process.env[m[1]] === undefined)
                process.env[m[1]] = v;
        }
    }
}
function int(name, def, min, max) {
    const v = process.env[name];
    if (v == null || v === '')
        return def;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max)
        throw new Error(`${name} must be an integer between ${min} and ${max}`);
    return n;
}
const list = (name) => (process.env[name] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
export async function loadConfig() {
    loadDotEnv();
    const mode = (process.env.HTTPS_MODE ?? (process.env.TLS_CERT_FILE ? 'files' : 'selfsigned'));
    if (!['selfsigned', 'files', 'off'].includes(mode))
        throw new Error('HTTPS_MODE must be selfsigned, files or off');
    let ffmpegPath = process.env.FFMPEG_PATH || null;
    if (!ffmpegPath) {
        try {
            ffmpegPath = (await import('ffmpeg-static')).default;
        }
        catch {
            ffmpegPath = null;
        }
    }
    const accessCode = (process.env.ACCESS_CODE ?? '').trim() || null;
    if (accessCode && accessCode.length < 6)
        throw new Error('ACCESS_CODE must be at least 6 characters');
    return {
        host: process.env.HOST ?? '0.0.0.0',
        port: int('PORT', 8443, 1, 65535),
        httpsMode: mode,
        tlsCertFile: process.env.TLS_CERT_FILE || null,
        tlsKeyFile: process.env.TLS_KEY_FILE || null,
        dataDir: path.resolve(process.env.DATA_DIR ?? path.join(here, '..', 'data')),
        staticDir: path.resolve(process.env.STATIC_DIR ?? path.join(here, '..', '..', 'client', 'dist')),
        accessCode,
        allowedRtmpHosts: list('ALLOWED_RTMP_HOSTS'),
        allowedOrigins: list('ALLOWED_ORIGINS'),
        maxStreams: int('MAX_STREAMS', 3, 1, 100),
        maxRooms: int('MAX_ROOMS', 500, 1, 100_000),
        maxControllersPerRoom: int('MAX_CONTROLLERS_PER_ROOM', 4, 1, 32),
        trustProxy: process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true',
        ffmpegPath,
        videoEncoder: process.env.VIDEO_ENCODER || 'libx264',
        x264Preset: process.env.X264_PRESET || 'veryfast',
    };
}
export function hostAllowed(cfg, host) {
    if (cfg.allowedRtmpHosts.length === 0)
        return true;
    const h = host.toLowerCase();
    return cfg.allowedRtmpHosts.some((p) => {
        const q = p.toLowerCase();
        return q.startsWith('*.') ? h === q.slice(2) || h.endsWith(q.slice(1)) : h === q;
    });
}
//# sourceMappingURL=config.js.map