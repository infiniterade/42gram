// SPDX-License-Identifier: AGPL-3.0-or-later
// 42GRAM: 「CAW Deposit」 in a message opens the side panel's own deposit box in a window
// (2026-12-02). The box is moved in and back, so there is one box: the same buttons, checks,
// messages and Withdraw (renderDepositBox / depositClick read it by its ids).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('a 「CAW Deposit」 link opens the deposit box in a window first, the side panel only without it', async () => {
  const main = await read('src/main.mjs');
  const branch = main.slice(main.indexOf(`if (event.target.closest?.('a[href="#deposit-box"]'))`));
  assert.ok(branch.indexOf('if (depositWindow?.open()) return;') > 0);
  assert.ok(branch.indexOf('if (depositWindow?.open()) return;') < branch.indexOf('sideDrawer?.show();'));
  // Moved, not copied: into the window, and back to where it was when the window closes.
  assert.match(main, /dialog\.replaceChildren\(who, box, actions\)/);
  assert.match(main, /dialog\.addEventListener\('close', \(\) => \{ home\.after\(box\); \}\)/);
  // Not closed while something is being sent.
  assert.match(main, /dialog\.addEventListener\('cancel', \(event\) => \{ if \(state\.busy\) event\.preventDefault\(\); \}\)/);
  // A page without the box in use (read-only, no Deposit) keeps the side panel.
  assert.match(main, /if \(box\.hidden \|\| getComputedStyle\(box\)\.display === 'none'\) return false;/);
  const html = await read('production.html');
  assert.equal(html.split('id="deposit-box"').length - 1, 1, 'one deposit box on the page');
});

test('before there is a CAW NAME, the box still shows what the wallet holds (not 「—」)', async () => {
  const main = await read('src/main.mjs');
  const render = main.slice(main.indexOf('async function renderDepositBox()'), main.indexOf('async function depositClick('));
  assert.match(render, /if \(tokenId === null\) \{[\s\S]*depositBox\.walletBalance\(\)[\s\S]*return;\s*\}/);
  const box = await read('src/caw-deposit.mjs');
  assert.match(box, /return writer\.account \? token\.balanceOf\(writer\.account\) : null;/);
  assert.match(box, /return \{ placed, bound, tokenWord: word, balances, walletBalance, deposit, withdraw, withdrawAll, claim \};/);
});
