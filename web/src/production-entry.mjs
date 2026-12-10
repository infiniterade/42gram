// SPDX-License-Identifier: AGPL-3.0-or-later
// Entry of the 42GRAM CAW Social pages (production.html, built by
// vite.production.config.mjs): the production site (real CAW) and its
// rehearsal (testCAW). The site is fixed by the page's data-mode. Until the
// site's contracts and Workers are written in (site-config.mjs), the page says
// so and loads nothing else: no wallet code runs and nothing is read or sent.
import { assertSiteOrigin } from './runtime-policy.mjs';
import { SITES, siteMissing } from './site-config.mjs';
import { T } from './i18n/index.mjs';

function stop(message) {
  const box = document.getElementById('main') || document.body;
  const note = Object.assign(document.createElement('p'), { className: 'demo-notice warn', textContent: message });
  box.replaceChildren(note);
}
const site = SITES[document.documentElement.dataset.mode];
try {
  if (!site) throw new Error('MODE_REQUIRED');
  assertSiteOrigin(window.location, site.host);
  if (siteMissing(site).length) {
    stop(site.id === 'production'
      ? T('42GRAM CAW Social は準備中です。公開まで、もう少しお待ちください。')
      : site.id === 'testnet'
        ? T('テストネットの画面は準備中です（コントラクトとサーバーがまだ設定されていません）。')
        : T('通し稽古の画面は準備中です（試験用のコントラクトとサーバーがまだ設定されていません）。'));
  } else {
    import('./main.mjs').catch(() => stop(T('画面を読み込めませんでした。ページを開き直してください。')));
  }
} catch {
  stop(site ? T('この画面は https://{host}/ で開いてください。', { host: site.host }) : T('画面の設定が正しくありません。'));
}
