// SPDX-License-Identifier: AGPL-3.0-or-later
// Entry of mainnet.html, mainnet-names.html, mainnet-names-v3.html and mainnet-names-v4.html: the real IDGRAM screen showing Infinite Drive records,
// read-only, served only on this PC by indexer/real-post-trial/compare-server.mjs.
import { assertLocalOrigin } from './runtime-policy.mjs';

function stop(message) {
  document.body.replaceChildren(Object.assign(document.createElement('p'), { textContent: message }));
}
try {
  assertLocalOrigin(window.location);
  if (!['mainnet-read', 'names-trial', 'names-v3', 'names-v4'].includes(document.documentElement.dataset.mode)) throw new Error('MODE_REQUIRED');
  import('./main.mjs').catch(() => stop('画面を読み込めませんでした。ページを開き直してください。'));
} catch {
  stop('この読み取り専用画面は、このPCの 127.0.0.1 からのみ利用できます。');
}
