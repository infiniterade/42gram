// SPDX-License-Identifier: AGPL-3.0-or-later
import { defineConfig } from 'vite';
import { copyFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SITES, siteMissing } from './src/site-config.mjs';
import { HOME_ICONS, manifestFor } from './src/web-manifest.mjs';
import { bergamotReady } from './scripts/bergamot-files.mjs';

// The 42GRAM CAW Social page (production.html) for one site of site-config.mjs:
//   npm run build:production  → dist-production/  (https://42g.pages.dev, real CAW)
//   npm run build:rehearsal   → dist-rehearsal/   (https://idgram-rehearsal.pages.dev, testCAW: the 通し稽古)
//   npm run build:testnet     → dist-testnet/     (https://42g-testnet.pages.dev, the 42 Chain Testnet: docs/TESTNET.md)
// (vite --mode production / rehearsal; works the same in PowerShell.)
// The page's site is written into its HTML here (data-mode). Its
// Content-Security-Policy (_headers) is made from the site's Workers: images
// only from itself and the photo server; connections to itself, the site's
// Workers, and any https validator the viewer chooses in 設定 (送り役 is open to
// anyone, as on caw.is). A site that is not ready still builds: its page only
// says that it is not ready (production-entry.mjs).
function replaceOnce(html, from, to) {
  if (html.split(from).length !== 2) throw new Error('site page: expected exactly one ' + JSON.stringify(from.slice(0, 60)));
  return html.replace(from, to);
}
const REHEARSAL_NOTICE = '<p><strong>通し稽古（testCAW）</strong> 本番と同じ画面・同じコントラクトのコードで、' +
  '価値のない試験用の testCAW を使って試す画面です。本物の CAW は使いません。この画面の「CAW」は testCAW のことです。</p>\n            ';
// In the slim notice line, before 「監査会社の監査は受けていません」.
const REHEARSAL_SHORT = '<strong>通し稽古（testCAW）</strong><span class="site-notes-dot">・</span>';
// The public test on the 42 Chain Testnet. Every text node has its English in i18n/en.mjs.
const TESTNET_NOTICE = (site) => '<p class="testnet-notice"><strong>テストネット（価値なし）</strong> ' +
  '42 Chain Testnet で、本番と同じ 42GRAM・42Channel を無料で試せる画面です。この画面の「42 Chain」はテストネットのこと、「CAW」は価値のない testCAW のことです。' +
  'テストネットの記録は本番には移りません。</p>\n            ' +
  // No space between Japanese and a Japanese link text; one space around a Latin one (42gAvatarMaker), as
  // elsewhere. i18n keeps a text node's own spaces, so the English is written to read right with them.
  '<p class="testnet-notice">手数料の TEST42 は<a href="' + site.chain.faucet + '" target="_blank" rel="noreferrer">テストネットの配布所</a>で、' +
  'testCAW は「CAW Deposit」の「testCAW をもらう」で、1 日 1 回 10,000,000 もらえます。' +
  'この画面では写真や画像を上げられません。アイコンには、CAW NAME や ' +
  '<a href="' + site.avatarMaker + '/" target="_blank" rel="noreferrer">42gAvatarMaker</a> のアバターなどの NFT を使えます。</p>\n            ';
// Where a newcomer gets the two tokens, in sight on the home (2026-12-09, testers asked 「テスト42ってどこで貰えるっけ」
// 「tcawは？どこで手に入る？」: the faucet link and 「testCAW をもらう」 sat in 「くわしく」 and, on phones, behind the icon).
const TESTNET_START = (site) => '<div class="testnet-start" role="group" aria-label="はじめに">' +
  '<span class="testnet-start-lead">はじめに</span>' +
  '<a class="outline-chip testnet-start-chip" href="' + site.chain.faucet + '" target="_blank" rel="noreferrer">① TEST42 をもらう ↗</a>' +
  '<button type="button" class="outline-chip testnet-start-chip" id="testnet-start-claim">② testCAW をもらう</button>' +
  '<span class="testnet-start-note">TEST42 は手数料に、testCAW は CAW NAME のミントと Deposit に使います（testCAW は 1 日 1 回）。</span></div>';
const TESTNET_SHORT = '<strong class="testnet-badge">TESTNET</strong><span class="site-notes-dot">・</span>';
const sitePage = (SITE, site, OUT) => ({
  name: '42gram-site-page',
  transformIndexHtml: {
    order: 'pre',
    handler(html, ctx) {
      // Only the 42GRAM page itself; the CAW buying guide (buy.html) is the same on every site.
      if (!/production\.html$/.test(ctx?.filename || ctx?.path || '')) return html;
      // 翻訳: Bergamot's files, copied to /bergamot/ by the board's build (docs/TRANSLATION.md).
      html = replaceOnce(html, 'data-mode="production"', 'data-mode="' + SITE + '"' + (bergamotReady() ? ' data-bergamot="/bergamot/"' : ''));
      if (SITE === 'testnet') {
        html = replaceOnce(html, '<!--SITE_NOTICE-->', TESTNET_NOTICE(site));
        html = replaceOnce(html, '<!--SITE_NOTICE_SHORT-->', TESTNET_SHORT);
        html = replaceOnce(html, '<!--SITE_START-->', TESTNET_START(site));
        html = replaceOnce(html, '<!--SITE_TAGLINE-->', '<span class="rail-tagline">42 Chain Testnet</span>');
        // The chip under the post button names the chain (production.html says 42 Chain（421018）).
        html = replaceOnce(html, '42 Chain（421018）・CAW NAME</p>', '42 Chain Testnet（421018001）・CAW NAME</p>');
        // testCAW is claimed, not bought: 「testCAW をもらう」 (TestCAWFaucet.claim, main.mjs).
        html = replaceOnce(html, '<!--BUY_LINK-->', '<p class="field-note testcaw-claim"><button type="button" class="outline-button" id="testcaw-claim-btn">testCAW をもらう</button>' +
          '<span class="testcaw-claim-note">1 日 1 回、10,000,000 testCAW（価値なし）</span></p>');
        html = replaceOnce(html, '<title>42GRAM CAW Social</title>', '<title>42GRAM CAW Social (Testnet)</title>');
      } else if (SITE === 'rehearsal') {
        html = replaceOnce(html, '<!--SITE_NOTICE-->', REHEARSAL_NOTICE);
        html = replaceOnce(html, '<!--SITE_NOTICE_SHORT-->', REHEARSAL_SHORT);
        html = replaceOnce(html, '<!--SITE_START-->', '');
        html = replaceOnce(html, '<!--SITE_TAGLINE-->', '<span class="rail-tagline">通し稽古（testCAW）</span>');
        html = replaceOnce(html, '<!--BUY_LINK-->', ''); // testCAW is not bought
        html = replaceOnce(html, '<title>42GRAM CAW Social</title>', '<title>42GRAM CAW Social（通し稽古）</title>');
      } else {
        html = replaceOnce(html, '<!--SITE_NOTICE-->', '');
        html = replaceOnce(html, '<!--SITE_NOTICE_SHORT-->', '');
        html = replaceOnce(html, '<!--SITE_START-->', '');
        html = replaceOnce(html, '<!--SITE_TAGLINE-->', '');
        // Real CAW: the buying guide (/buy/) from the CAW Deposit box.
        html = replaceOnce(html, '<!--BUY_LINK-->', '<p class="field-note buy-link"><a href="/buy/">CAW を買う（BNB Chain / Ethereum の USDT から）</a></p>');
      }
      return html;
    }
  },
  closeBundle() {
    renameSync(resolve(OUT, 'production.html'), resolve(OUT, 'index.html'));
    // The CAW buying guide at /buy/.
    mkdirSync(resolve(OUT, 'buy'), { recursive: true });
    renameSync(resolve(OUT, 'buy.html'), resolve(OUT, 'buy', 'index.html'));
    copyFileSync(resolve('public/favicon.svg'), resolve(OUT, 'favicon.svg'));
    // Home-screen icon (「ホーム画面に追加」): the web app manifest and its icons.
    for (const icon of HOME_ICONS) copyFileSync(resolve('public', icon), resolve(OUT, icon));
    writeFileSync(resolve(OUT, 'manifest.webmanifest'), JSON.stringify(manifestFor(SITE), null, 2) + '\n');
    const workers = [site.indexer, site.validator, site.photos, site.translator].filter(Boolean).join(' ');
    writeFileSync(resolve(OUT, '_headers'), ['/*',
      // 'wasm-unsafe-eval': Bergamot (/bergamot/, copied by the board's build) runs WebAssembly.
      `  Content-Security-Policy: default-src 'self'; script-src 'self'${bergamotReady() ? " 'wasm-unsafe-eval'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data:${site.photos ? ' ' + site.photos : ''}; font-src 'self'; ` +
        `connect-src 'self' ${workers ? workers + ' ' : ''}https:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      '  X-Content-Type-Options: nosniff',
      '  Referrer-Policy: no-referrer',
      '  Permissions-Policy: camera=(), microphone=(), geolocation=()', ''].join('\n'));
  }
});

export default defineConfig(({ mode }) => {
  const SITE = mode === 'rehearsal' || mode === 'testnet' ? mode : 'production';
  const site = SITES[SITE];
  const OUT = resolve('dist-' + SITE);
  const missing = siteMissing(site);
  if (missing.length) console.warn('[' + SITE + '] not ready yet (' + missing.join(', ') + '): the page will say so and load nothing else.');
  return {
  base: '/',
  publicDir: false,
  plugins: [sitePage(SITE, site, OUT)],
  // shared/ sits outside web/: without this it would take ethers from the repo root's
  // node_modules (or fail when there is none) and the page would carry two copies.
  resolve: { dedupe: ['ethers', '@ipld/dag-cbor'] },
  build: {
    outDir: 'dist-' + SITE,
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    assetsInlineLimit: 0,
    modulePreload: false,
    rollupOptions: {
      // The 42GRAM page, and the CAW buying guide (/buy/; its own script and styles, nothing shared).
      input: { site: 'production.html', buy: 'buy.html' },
      output: { entryFileNames: (chunk) => (chunk.name === 'buy' ? 'assets/buy-guide.js' : 'assets/42gram.js'),
        chunkFileNames: 'assets/42gram-[name].js', assetFileNames: 'assets/[name][extname]' }
    }
  }
  };
});
