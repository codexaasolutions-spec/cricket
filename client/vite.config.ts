import { defineConfig, loadEnv, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/** Serves the pose library's WebAssembly from our own origin (the CSP allows nothing else). */
const poseWasm = () => {
  const dir = path.join(path.dirname(createRequire(import.meta.url).resolve('@mediapipe/tasks-vision')), 'wasm');
  const files = ['vision_wasm_internal.js', 'vision_wasm_internal.wasm'];
  return {
    name: 'pose-wasm',
    configureServer(server: ViteDevServer) {
      for (const f of files) server.middlewares.use(`/pose/${f}`, (_req, res) => { res.setHeader('Content-Type', f.endsWith('.js') ? 'text/javascript' : 'application/wasm'); fs.createReadStream(path.join(dir, f)).pipe(res); });
    },
    generateBundle(this: { emitFile(f: { type: 'asset'; fileName: string; source: Uint8Array }): string }) { for (const f of files) this.emitFile({ type: 'asset', fileName: `pose/${f}`, source: fs.readFileSync(path.join(dir, f)) }); },
  };
};

// In development the gateway (server/) runs separately; /api and /ws are proxied to it.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const gateway = env.GATEWAY_DEV_URL || 'https://localhost:8443';
  return {
    plugins: [
      react(),
      tailwindcss(),
      poseWasm(),
      VitePWA({
        registerType: 'prompt',
        injectRegister: null,
        includeAssets: ['icons/icon.svg', 'icons/pocket-cricket-icon-216.png'],
        manifest: {
          name: 'Pocket Cricket Broadcast Studio',
          short_name: 'Pocket Cricket',
          description: 'Score cricket, stream to Facebook Live with broadcast graphics, and pair a second phone for scoring.',
          start_url: '/',
          scope: '/',
          display: 'standalone',
          orientation: 'any',
          background_color: '#080f1c',
          theme_color: '#080f1c',
          categories: ['sports', 'productivity'],
          icons: [
            { src: '/icons/pocket-cricket-icon-216.png', sizes: '216x216', type: 'image/png' },
            { src: '/icons/pocket-cricket-icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: '/icons/pocket-cricket-icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
            { src: '/icons/icon.svg', sizes: 'any', type: 'image/svg+xml' },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,svg,png,woff2,webmanifest}'],
          // 23 MB that only the bowling action check needs; the browser caches it on first use.
          globIgnores: ['pose/**'],
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/api\//, /^\/ws\//],
          cleanupOutdatedCaches: true,
          maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        },
        devOptions: { enabled: false },
      }),
    ],
    build: { target: 'es2022', sourcemap: true, chunkSizeWarningLimit: 900 },
    worker: { format: 'es' },
    server: {
      host: true,
      proxy: {
        '/api': { target: gateway, changeOrigin: true, secure: false },
        '/ws': { target: gateway, ws: true, changeOrigin: true, secure: false },
      },
    },
  };
});
