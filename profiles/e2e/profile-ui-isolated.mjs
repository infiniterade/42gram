// SPDX-License-Identifier: AGPL-3.0-or-later
// UI verification with the real local Anvil signer and an isolated in-memory profile store.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import { chromium } from '../../web/node_modules/playwright-core/index.mjs';
import { buildWorker } from '../scripts/build.mjs';
const network = JSON.parse(await readFile(new URL('../../indexer/dev/network-profile.json', import.meta.url), 'utf8'));
assert.equal(network.chainId, 31337);
const mf = new Miniflare({ modules: true, scriptPath: await buildWorker(), compatibilityDate: '2025-01-01', cf: false,
  host: '127.0.0.1', port: 18789, d1Databases: { DB: crypto.randomUUID() },
  bindings: { CHAIN_ID: '31337', RPC_URL: 'http://127.0.0.1:8545', ACCOUNT_COLLECTIONS: network.collections[0].address, ALLOWED_ORIGINS: 'http://127.0.0.1:5173' } });
let browser;
try {
  await mf.ready;
  const db = await mf.getD1Database('DB');
  const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
  for (const stmt of schema.split(';').map(s => s.replace(/--[^\n]*/g, '').trim()).filter(Boolean)) await db.prepare(stmt).run();
  browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const page = await browser.newPage();
  await page.route('**/profiles-api/**', async route => {
    const url = new URL(route.request().url());
    const response = await route.fetch({ url: 'http://127.0.0.1:18789' + url.pathname.replace(/^\/profiles-api/, '') + url.search });
    await route.fulfill({ response });
  });
  await page.goto('http://127.0.0.1:5173/local.html');
  await page.locator('#test-account-btn').click();
  await page.getByText('試験用アカウントで接続しました。投稿はこのパソコン内の試験用チェーンに記録されます。').waitFor();
  await page.locator('#login-link').click();
  await page.getByRole('button', { name: '@mineoshi でログイン' }).click();
  await page.locator('#profile-edit-btn').click();
  await page.locator('#profile-name').fill('保存の試験');
  await page.locator('#profile-bio-input').fill('ローカルの一時データ');
  await page.locator('#profile-save').click();
  await page.waitForFunction(() => document.querySelector('#activity-status')?.classList.contains('error') || document.querySelector('#profile-display-name')?.textContent === '保存の試験', null, { timeout: 15000 });
  if (await page.locator('#activity-status').evaluate(el => el.classList.contains('error'))) throw new Error(await page.locator('#activity-status').innerText());
  assert.equal(await page.locator('#profile-display-name').innerText(), '保存の試験');
  await page.locator('#refresh-btn').click();
  assert.equal(await page.locator('#profile-display-name').innerText(), '保存の試験');
  console.log('PROFILE_UI_SAVE_AND_RELOAD_PASS (isolated in-memory profile store; test NFT #3)');
} finally { await browser?.close(); await mf.dispose(); }
