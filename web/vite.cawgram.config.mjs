// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from 'vite';
import { copyFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BERGAMOT_DIR, bergamotReady, copyBergamot } from './scripts/bergamot-files.mjs';
import { cawgramHead } from './scripts/cawgram-head.mjs';

// CAWGRAM for https://cawgram.pages.dev (its own Pages project): cawgram.html,
// read only. It reads from a 42GRAM Indexer and CAWGRAM's QL1 reader, both
// Cloudflare Workers, named in the page's HTML. Output: dist-cawgram/ (index.html).
// Until production the 42 side is the 42 Chain Testnet's Indexer (2026-12-12; its
// wrangler.testnet.toml lets https://cawgram.pages.dev read, GET only).
//
// CAWGRAM_LOCAL=<id-state-url>,<ql1-base-url> builds a rehearsal copy that reads
// from Workers on this PC instead (never published).
//
// CAWGRAM_ID_STATE=<url> (used by `npm run build:cawgram:production`) points
// the ID side at the production Indexer instead: the production deployment
// of indexer/worker (wrangler.production.toml, bound-v1 profile on 421018),
// at <its base URL>/api/names-v4/idgram-state. Until that Worker is deployed
// on production day there is no such URL, so the production build refuses
// to run (scripts/build-cawgram-production.mjs) and the published CAWGRAM
// keeps reading the testnet below. No address is written here.
const PROD = {
  idState: 'https://idgram-indexer-testnet.infiniterade42.workers.dev/api/names-v4/idgram-state',
  idChain: '421018001',
  ql1: 'https://cawgram-ql1.infiniterade42.workers.dev/api/ql1/'
};
const local = process.env.CAWGRAM_LOCAL ? process.env.CAWGRAM_LOCAL.split(',') : null;
const production = process.env.CAWGRAM_ID_STATE || null;
if (production && (!/^https:\/\/\S+$/.test(production) || production.includes('__PRODUCTION_'))) {
  throw new Error('CAWGRAM_ID_STATE must be the real production idgram-state URL (no placeholders)');
}
// A local rehearsal reads its PC Workers with the testnet's chain id unless CAWGRAM_ID_CHAIN says otherwise.
const use = local ? { idState: local[0], idChain: process.env.CAWGRAM_ID_CHAIN || PROD.idChain, ql1: local[1] }
  : production ? { idState: production, idChain: '421018', ql1: PROD.ql1 } : PROD;
const OUT = resolve(local ? 'dist-cawgram-local' : 'dist-cawgram');
// 設定 → 翻訳 (2026-12-12): when web/bergamot/ is complete (npm run bergamot:fetch), it is copied
// next to the page (/bergamot/) as for 42GRAM, the page is told where (data-bergamot) and the CSP
// lets it run WebAssembly. Without it, posts are translated where the browser can (desktop Chrome).
const BERGAMOT = bergamotReady();
const origin = (url) => new URL(url).origin;

function replaceOnce(html, from, to) {
  if (html.split(from).length !== 2) throw new Error('cawgram page: expected exactly one ' + JSON.stringify(from.slice(0, 60)));
  return html.replace(from, to);
}
const cawgramPage = {
  name: 'cawgram-page',
  transformIndexHtml: {
    order: 'pre',
    handler(html) {
      // The description and the OGP card name the network this build reads (2026-12-12 audit).
      html = cawgramHead(html, use.idChain);
      html = replaceOnce(html, 'data-id-state="' + PROD.idState + '"', 'data-id-state="' + use.idState + '"');
      html = replaceOnce(html, 'data-id-chain="' + PROD.idChain + '"', 'data-id-chain="' + use.idChain + '"' + (BERGAMOT ? ' data-bergamot="/bergamot/"' : ''));
      return replaceOnce(html, 'data-ql1="' + PROD.ql1 + '"', 'data-ql1="' + use.ql1 + '"');
    }
  },
  closeBundle() {
    renameSync(resolve(OUT, 'cawgram.html'), resolve(OUT, 'index.html'));
    // CAWGRAM's own favicon: the round CAW logo (the CAW community's, not under this repository's
    // licenses: NOTICE), 2026-12-12. 42GRAM and 42Channel keep the 42 one.
    copyFileSync(resolve('public/cawgram-favicon.png'), resolve(OUT, 'favicon.png'));
    if (BERGAMOT) copyBergamot(BERGAMOT_DIR, resolve(OUT, 'bergamot'));
    // Cloudflare Pages headers: the page talks only to itself and the two readers.
    writeFileSync(resolve(OUT, '_headers'), ['/*',
      "  Content-Security-Policy: default-src 'self'; script-src 'self'" + (BERGAMOT ? " 'wasm-unsafe-eval'" : '') + "; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; " +
        `connect-src 'self' ${origin(use.idState)} ${origin(use.ql1)}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      '  X-Content-Type-Options: nosniff',
      '  Referrer-Policy: no-referrer',
      '  Permissions-Policy: camera=(), microphone=(), geolocation=()', ''].join('\n'));
  }
};

export default defineConfig({
  base: '/',
  publicDir: false,
  plugins: [cawgramPage],
  build: {
    outDir: OUT,
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    assetsInlineLimit: 0,
    modulePreload: false,
    rollupOptions: {
      input: { cawgram: 'cawgram.html' },
      output: { entryFileNames: 'assets/cawgram.js', chunkFileNames: 'assets/cawgram-[name].js', assetFileNames: 'assets/[name][extname]' }
    }
  }
});
