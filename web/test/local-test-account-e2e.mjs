// SPDX-License-Identifier: AGPL-3.0-or-later
// Real browser against the disposable local Anvil; never uses user wallets.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
const base = 'http://127.0.0.1:5173';
const testText = 'ローカル試験アカウントでの投稿確認 ' + Date.now();
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
try {
  const context = await browser.newContext();
  const idgram = await context.newPage();
  const cawgram = await context.newPage();
  await Promise.all([idgram.goto(base + '/local.html'), cawgram.goto(base + '/cawgram-local.html')]);
  await idgram.locator('#test-account-btn').click();
  await idgram.getByText('試験用アカウントで接続しました。投稿はこのパソコン内の試験用チェーンに記録されます。').waitFor();
  assert.match(await idgram.locator('#wallet-label').innerText(), /試験用/);
  await idgram.locator('#post-text').fill(testText);
  assert.equal(await idgram.locator('#publish-btn').isEnabled(), true);
  await idgram.locator('#publish-btn').click();
  await idgram.waitForFunction(text => document.querySelector('#activity-status')?.classList.contains('error') || [...document.querySelectorAll('#feed .post-text')].some(el => el.textContent === text), testText, { timeout: 20000 });
  if (await idgram.locator('#activity-status').evaluate(el => el.classList.contains('error'))) throw new Error(await idgram.locator('#activity-status').innerText());
  await idgram.locator('#feed').getByText(testText).waitFor({ timeout: 20000 });
  await cawgram.locator('#refresh').click();
  await cawgram.locator('#feed').getByText(testText).waitFor();
  const state = await (await fetch('http://127.0.0.1:8787/v1/local/state')).json();
  assert.equal(state.mode, 'LOCAL_ONLY');
  assert.equal(state.profile.chainId, 31337);
  assert.ok(state.snapshot.posts.some(p => p.text === testText));
  const disconnected = await context.newPage();
  await disconnected.goto(base + '/local.html');
  await disconnected.waitForFunction(() => document.querySelector('#block-label')?.textContent.startsWith('#'));
  await disconnected.route('**/test-rpc', route => route.abort());
  await disconnected.locator('#test-account-btn').click();
  await disconnected.waitForFunction(() => document.querySelector('#activity-status')?.classList.contains('error'));
  assert.match(await disconnected.locator('#wallet-label').innerText(), /未接続/);
  assert.equal(await disconnected.locator('#publish-btn').isEnabled(), false);
  console.log(JSON.stringify({ result: 'PASS', chainId: 31337, checks: ['local test account connects without browser wallet', 'post saved to local test chain', 'CAWGRAM reads the post', 'RPC failure leaves account disconnected'] }, null, 2));
} finally { await browser.close(); }
