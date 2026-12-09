import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

// In development the gateway (web-app/server) runs separately; /api and /ws are proxied to it.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const gateway = env.GATEWAY_DEV_URL || 'https://localhost:8443';
  return {
    plugins: [
      react(),
      tailwindcss(),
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
