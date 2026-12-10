// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from 'vite';
import { renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BERGAMOT_DIR, bergamotReady, copyBergamot } from './scripts/bergamot-files.mjs';

// 42GRAM BBS (bbs.html, docs/BBS.md):
//   npm run build:bbs              → dist-bbs-demo/          the wallet-less demo (any static host)
//   npm run build:production       → dist-production/ with the board in dist-production/bbs/ (both builds;
//                                    42GRAM's menu links to /bbs/, so the site is never put up without it)
//   npm run build:bbs:production   → dist-production/bbs/ only, again (after build:production); https://42g.pages.dev/bbs/
//   npm run build:bbs:rehearsal    → dist-rehearsal/bbs/ only, again (after build:rehearsal)
// On a site the board is a folder of 42GRAM's own build, so it has 42GRAM's
// address and its _headers (Content-Security-Policy) cover it too, and this
// browser's CAW NAME, validator choice and 送信待ち lock are the same on both.
// Bergamot (翻訳 in the browser, docs/TRANSLATION.md): when web/bergamot/ is complete it is
// copied next to the board (dist-<site>/bergamot/, i.e. /bergamot/ on the site; the demo's own
// bergamot/) and the page is told where it is (data-bergamot).
const MODES = { demo: 'dist-bbs-demo', production: 'dist-production/bbs', rehearsal: 'dist-rehearsal/bbs', testnet: 'dist-testnet/bbs' };

export default defineConfig(({ mode }) => {
  const MODE = Object.hasOwn(MODES, mode) ? mode : 'demo';
  const OUT = resolve(MODES[MODE]);
  const BERGAMOT = bergamotReady();
  // Relative for the demo (any folder of any host); the site's root for a site.
  const bergamotUrl = MODE === 'demo' ? 'bergamot/' : '/bergamot/';
  return {
    base: MODE === 'demo' ? './' : '/bbs/',
    publicDir: false,
    // shared/ sits outside web/: without this ethers would be looked for in the repo root's
    // node_modules (and the build fails when there is none), as in vite.production.config.mjs.
    resolve: { dedupe: ['ethers', '@ipld/dag-cbor'] },
    plugins: [{
      name: '42gram-bbs-page',
      transformIndexHtml: {
        order: 'pre',
        handler(html) {
          if (html.split('data-mode="demo"').length !== 2) throw new Error('bbs.html: expected exactly one data-mode="demo"');
          html = html.replace('data-mode="demo"', 'data-mode="' + MODE + '"' + (BERGAMOT ? ' data-bergamot="' + bergamotUrl + '"' : ''));
          if (MODE === 'rehearsal') html = html.replace('<title>42GRAM BBS</title>', '<title>42GRAM BBS（通し稽古）</title>');
          if (MODE === 'testnet') html = html.replace('<title>42Channel</title>', '<title>42Channel (Testnet)</title>');
          return html;
        }
      },
      closeBundle() {
        renameSync(resolve(OUT, 'bbs.html'), resolve(OUT, 'index.html'));
        if (BERGAMOT) copyBergamot(BERGAMOT_DIR, MODE === 'demo' ? resolve(OUT, 'bergamot') : resolve(OUT, '..', 'bergamot'));
        if (MODE === 'demo') {
          writeFileSync(resolve(OUT, '_headers'), ['/*',
            `  Content-Security-Policy: default-src 'self'; script-src 'self'${BERGAMOT ? " 'wasm-unsafe-eval'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; ` +
              "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            '  X-Content-Type-Options: nosniff', '  Referrer-Policy: no-referrer', ''].join('\n'));
        }
      }
    }],
    build: {
      outDir: OUT,
      emptyOutDir: true,
      sourcemap: false,
      target: 'es2022',
      assetsInlineLimit: 0,
      modulePreload: false,
      rollupOptions: {
        input: { bbs: 'bbs.html' },
        output: { entryFileNames: 'assets/bbs.js', chunkFileNames: 'assets/bbs-[name].js', assetFileNames: 'assets/[name][extname]' }
      }
    }
  };
});
