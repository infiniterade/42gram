// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from 'vite';

export default defineConfig({
  // Public builds exclude local.html and all wallet/Anvil code.
  build: { rollupOptions: { input: 'index.html' }, sourcemap: false },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false, rewrite: (path) => path.replace(/^\/api/, '') },
      // Local unlocked Anvil development accounts; never included in public build.
      '/test-rpc': { target: 'http://127.0.0.1:8545', changeOrigin: false, rewrite: () => '/' },
      // Local profile Worker (profiles/ `npm run dev:local`), development only.
      '/profiles-api': { target: 'http://127.0.0.1:8788', changeOrigin: false, rewrite: (path) => path.replace(/^\/profiles-api/, '') }
    }
  },
  preview: { host: '127.0.0.1' }
});
