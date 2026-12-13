// SPDX-License-Identifier: AGPL-3.0-or-later
// Entry of 42GRAM BBS (bbs.html). The page's mode is fixed in its HTML
// (data-mode), never taken from the URL or storage:
//   demo                    wallet-less, this browser only (bbs-demo.mjs)
//   production / rehearsal  42 Chain with 42GRAM's site (site-config.mjs, bbs-chain.mjs),
//                           placed at https://<the site's host>/bbs/
import './bbs.css';
// 共有 on a topic's page (share-link.mjs).
import './share.css';
import { startBoard } from './bbs.mjs';
import { T, captureStaticText } from './i18n/index.mjs';
import { dropExternalBrowserMark } from './mobile-wallet.mjs';

// The page's own words (「メインへ移動」) and <html lang>, in the chosen language, as 42GRAM's (main.mjs).
captureStaticText(document.body).apply();
// Opened from LINE with 「ブラウザーで開く」 (?openExternalBrowser=1): the mark is not kept in the address.
dropExternalBrowserMark();
const root = document.getElementById('bbs');
const stop = (message) => {
  const note = document.createElement('p');
  note.className = 'bbs-notice';
  note.textContent = message;
  root.replaceChildren(note);
};
// 42GRAM's colour choice (theme.mjs); the same key, so the same choice on the same address.
try {
  const theme = localStorage.getItem('idgram.theme.v1');
  if (['day', 'blue', 'night'].includes(theme)) document.documentElement.dataset.theme = theme;
} catch { /* the default colours */ }

const mode = document.documentElement.dataset.mode;
// Bergamot (translation in this browser): the folder the build put its files in, or none.
const bergamotUrl = document.documentElement.dataset.bergamot || null;
if (mode === 'demo') {
  import('./bbs-demo.mjs').then(({ createDemoBackend }) => startBoard({ backend: createDemoBackend(), root, bergamotUrl }))
    .catch(() => stop(T('画面を読み込めませんでした。ページを開き直してください。')));
} else {
  Promise.all([import('./site-config.mjs'), import('./runtime-policy.mjs')]).then(async ([{ SITES, siteMissing }, { assertSiteOrigin }]) => {
    const site = SITES[mode];
    if (!site) { stop(T('画面の設定が正しくありません。')); return; }
    try { assertSiteOrigin(window.location, site.host); }
    catch { stop(T('この掲示板は {address} で開いてください。', { address: 'https://' + site.host + '/bbs/' })); return; }
    if (siteMissing(site).length) { stop(T('42Channel は準備中です。42GRAM の公開と同じときに開きます。')); return; }
    const { createChainBackend } = await import('./bbs-chain.mjs');
    startBoard({ backend: createChainBackend(site), root, bergamotUrl });
  }).catch(() => stop(T('画面を読み込めませんでした。ページを開き直してください。')));
}
