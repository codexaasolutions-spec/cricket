#!/usr/bin/env node
// Pocket Cricket Broadcast Gateway: serves the PWA over HTTPS, relays two-phone scoring and publishes
// the composited broadcast to Facebook Live (RTMPS).
import { loadConfig } from './config.js';
import { tlsMaterial } from './tls.js';
import { startServer } from './server.js';
import { lanAddresses } from './net.js';
import { log } from './log.js';
async function main() {
    const cfg = await loadConfig();
    const tls = await tlsMaterial(cfg);
    const running = await startServer(cfg, tls);
    const scheme = tls ? 'https' : 'http';
    process.stdout.write(`\n  Pocket Cricket Broadcast Studio gateway\n  Local:   ${scheme}://localhost:${running.port}/\n`);
    for (const ip of lanAddresses())
        process.stdout.write(`  Network: ${scheme}://${ip}:${running.port}/\n`);
    if (!cfg.accessCode)
        process.stdout.write('  Note: ACCESS_CODE is not set; anyone who can reach this gateway can use it to stream.\n');
    process.stdout.write('\n');
    const stop = async (sig) => { log.info('shutting down', { sig }); await running.close(); process.exit(0); };
    process.on('SIGINT', () => void stop('SIGINT'));
    process.on('SIGTERM', () => void stop('SIGTERM'));
}
main().catch((e) => { log.error('failed to start', { err: String(e.message) }); process.exit(1); });
//# sourceMappingURL=index.js.map