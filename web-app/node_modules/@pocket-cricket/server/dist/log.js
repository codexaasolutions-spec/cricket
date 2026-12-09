// Minimal structured logger that redacts stream keys and access codes. Never pass raw keys here.
const secrets = new Set();
export function registerSecret(s) { if (s && s.length >= 4)
    secrets.add(s); }
export function forgetSecret(s) { if (s)
    secrets.delete(s); }
export function redact(text) {
    let t = text;
    for (const s of secrets)
        t = t.split(s).join('••••');
    // Facebook-style keys and anything after an rtmp(s) app path.
    t = t.replace(/FB-[A-Za-z0-9_\-?&=]+/g, 'FB-••••');
    t = t.replace(/(rtmps?:\/\/[^\s/]+\/[^\s/]+\/)[^\s'"]+/gi, '$1••••');
    return t;
}
function line(level, msg, extra) {
    const rec = { t: new Date().toISOString(), level, msg: redact(msg), ...(extra ? JSON.parse(redact(JSON.stringify(extra))) : {}) };
    (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(JSON.stringify(rec) + '\n');
}
export const log = {
    info: (m, e) => line('info', m, e),
    warn: (m, e) => line('warn', m, e),
    error: (m, e) => line('error', m, e),
};
//# sourceMappingURL=log.js.map