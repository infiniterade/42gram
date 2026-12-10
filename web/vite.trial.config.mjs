// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from 'vite';
import { copyFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// The Anchor V4 trial screen for https://idgram-trial.pages.dev (its own Pages
// project; the public demo at idgram.pages.dev stays without wallet code). It is
// mainnet-names-v4.html with three changes made here, so the two stay the same
// screen: the page's mode (names-v4-public: the Indexer and the validator on
// Cloudflare Workers), its entry (trial-entry.mjs: only on that address), and
// no links to this PC's other trial pages. Output: dist-trial/ (index.html).
const INDEXER = 'https://idgram-indexer.infiniterade42.workers.dev';
const VALIDATOR = 'https://idgram-validator.infiniterade42.workers.dev';
// Photos, display names and icons (NFT pictures come through it too, never from their own hosts).
const PHOTOS = 'https://idgram-trial-photos.infiniterade42.workers.dev';
const OUT = resolve('dist-trial');

function replaceOnce(html, from, to) {
  if (html.split(from).length !== 2) throw new Error('trial page: expected exactly one ' + JSON.stringify(from.slice(0, 60)));
  return html.replace(from, to);
}
const trialPage = {
  name: 'idgram-trial-page',
  transformIndexHtml: {
    order: 'pre',
    handler(html) {
      html = replaceOnce(html, 'data-mode="names-v4"', 'data-mode="names-v4-public"');
      html = replaceOnce(html, '<script type="module" src="/src/mainnet-entry.mjs"></script>',
        '<script type="module" src="/src/trial-entry.mjs"></script>');
      html = replaceOnce(html, '<p class="rail-tagline"><a href="/idgram-test/">これまでの試験画面へ</a>　<a href="/names/">名前の画面へ</a></p>', '');
      html = replaceOnce(html, '。このパソコンだけで使います', '（Infinite Drive の本番チェーン）');
      return html;
    }
  },
  closeBundle() {
    renameSync(resolve(OUT, 'mainnet-names-v4.html'), resolve(OUT, 'index.html'));
    copyFileSync(resolve('public/favicon.svg'), resolve(OUT, 'favicon.svg'));
    // Cloudflare Pages headers: the page talks only to itself and the three Workers;
    // images come only from itself and the photo Worker.
    writeFileSync(resolve(OUT, '_headers'), ['/*',
      `  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: ${PHOTOS}; font-src 'self'; ` +
        `connect-src 'self' ${INDEXER} ${VALIDATOR} ${PHOTOS}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      '  X-Content-Type-Options: nosniff',
      '  Referrer-Policy: no-referrer',
      '  Permissions-Policy: camera=(), microphone=(), geolocation=()', ''].join('\n'));
  }
};

export default defineConfig({
  base: '/',
  publicDir: false,
  plugins: [trialPage],
  build: {
    outDir: 'dist-trial',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    assetsInlineLimit: 0,
    modulePreload: false,
    rollupOptions: {
      input: { trial: 'mainnet-names-v4.html' },
      output: { entryFileNames: 'assets/idgram-trial.js', chunkFileNames: 'assets/idgram-trial-[name].js', assetFileNames: 'assets/[name][extname]' }
    }
  }
});
