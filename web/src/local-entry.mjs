// SPDX-License-Identifier: AGPL-3.0-or-later
import { assertLocalOrigin } from './runtime-policy.mjs';
try {
  assertLocalOrigin(window.location);
  await import('./main.mjs');
} catch {
  document.body.replaceChildren(Object.assign(document.createElement('p'), {
    textContent: 'ローカルチェーン実験画面は、このPCの localhost / 127.0.0.1 / [::1] からのみ利用できます。公開デモをご利用ください。'
  }));
}
