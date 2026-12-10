// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from 'vite';
import { copyFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// CAWGRAM for https://cawgram.pages.dev (its own Pages project): cawgram.html,
// read only. It reads from the IDGRAM Indexer and CAWGRAM's QL1 reader, both
// Cloudflare Workers, named in the page's HTML. Output: dist-cawgram/ (index.html).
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
// keeps reading the trial state below. No address is written here.
const PROD = {
  idState: 'https://idgram-indexer.infiniterade42.workers.dev/api/names-v4/idgram-state',
  ql1: 'https://cawgram-ql1.infiniterade42.workers.dev/api/ql1/'
};
const local = process.env.CAWGRAM_LOCAL ? process.env.CAWGRAM_LOCAL.split(',') : null;
const production = process.env.CAWGRAM_ID_STATE || null;
if (production && (!/^https:\/\/\S+$/.test(production) || production.includes('__PRODUCTION_'))) {
  throw new Error('CAWGRAM_ID_STATE must be the real production idgram-state URL (no placeholders)');
}
const use = local ? { idState: local[0], ql1: local[1] } : production ? { idState: production, ql1: PROD.ql1 } : PROD;
const OUT = resolve(local ? 'dist-cawgram-local' : 'dist-cawgram');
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
      html = replaceOnce(html, 'data-id-state="' + PROD.idState + '"', 'data-id-state="' + use.idState + '"');
      return replaceOnce(html, 'data-ql1="' + PROD.ql1 + '"', 'data-ql1="' + use.ql1 + '"');
    }
  },
  closeBundle() {
    renameSync(resolve(OUT, 'cawgram.html'), resolve(OUT, 'index.html'));
    copyFileSync(resolve('public/favicon.svg'), resolve(OUT, 'favicon.svg'));
    // Cloudflare Pages headers: the page talks only to itself and the two readers.
    writeFileSync(resolve(OUT, '_headers'), ['/*',
      "  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; " +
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
