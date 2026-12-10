// SPDX-License-Identifier: AGPL-3.0-or-later
// Entry of trial.html: the Anchor V4 trial screen published at
// https://idgram-trial.pages.dev (see vite.trial.config.mjs). It reads and hands
// over through the Cloudflare Workers named in view-mode.mjs ('names-v4-public').
import { assertTrialOrigin, TRIAL_HOST } from './runtime-policy.mjs';

function stop(message) {
  document.body.replaceChildren(Object.assign(document.createElement('p'), { textContent: message }));
}
try {
  assertTrialOrigin(window.location);
  if (document.documentElement.dataset.mode !== 'names-v4-public') throw new Error('MODE_REQUIRED');
  import('./main.mjs').catch(() => stop('画面を読み込めませんでした。ページを開き直してください。'));
} catch {
  stop('この試験画面は https://' + TRIAL_HOST + '/ で開いてください。');
}
