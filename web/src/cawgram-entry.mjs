// SPDX-License-Identifier: AGPL-3.0-or-later
// Entry of cawgram.html (published at https://cawgram.pages.dev, see
// vite.cawgram.config.mjs). The page only reads: no wallet, no signing.
import { assertCawgramOrigin, CAWGRAM_HOST } from './runtime-policy.mjs';
import { T } from './i18n/index.mjs';

function stop(message) {
  document.body.replaceChildren(Object.assign(document.createElement('p'), { textContent: message }));
}
try {
  assertCawgramOrigin(window.location);
  import('./cawgram.mjs').catch(() => stop(T('画面を読み込めませんでした。ページを開き直してください。')));
} catch {
  stop(T('CAWGRAM は https://{host}/ で開いてください。', { host: CAWGRAM_HOST }));
}
