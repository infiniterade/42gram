// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from 'vite';

// Builds mainnet.html, mainnet-names.html, mainnet-names-v3.html and mainnet-names-v4.html (Infinite Drive views of
// the real IDGRAM screen: CAWID, and the CAW NAME TEST names trial) into the trial folder, where compare-server.mjs serves it at
// http://127.0.0.1:8797/idgram/ on this PC only. Never part of the public build.
export default defineConfig({
  base: './',
  build: {
    outDir: '../indexer/real-post-trial/idgram-view',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    assetsInlineLimit: 0,
    modulePreload: false,
    rollupOptions: {
      input: { mainnet: 'mainnet.html', names: 'mainnet-names.html', namesV3: 'mainnet-names-v3.html', namesV4: 'mainnet-names-v4.html' },
      // Fixed names: an update overwrites the same files.
      output: { entryFileNames: 'assets/idgram.js', chunkFileNames: 'assets/idgram-[name].js', assetFileNames: 'assets/[name][extname]' }
    }
  }
});
