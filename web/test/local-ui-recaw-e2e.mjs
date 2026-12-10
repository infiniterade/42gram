// SPDX-License-Identifier: AGPL-3.0-or-later
// Drives IDGRAM with an injected Anvil-only development wallet; never use real wallets.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { HDNodeWallet, JsonRpcProvider, NonceManager } from 'ethers';
const rpc = new JsonRpcProvider('http://127.0.0.1:8545', 31337, { staticNetwork: true, cacheTimeout: -1 });
assert.equal((await rpc.getNetwork()).chainId, 31337n);
const wallet = HDNodeWallet.fromPhrase('test test test test test test test test test test test junk', undefined, "m/44'/60'/0'/0/1").connect(rpc);
const signer = new NonceManager(wallet);
const state = await (await fetch('http://127.0.0.1:8787/v1/local/state')).json();
assert.equal(state.mode, 'LOCAL_ONLY');
assert.equal(state.profile.chainId, 31337);
assert.equal(state.snapshot.recaws.length, 0);
assert.equal(state.snapshot.posts.length, 1);
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
try {
  const context = await browser.newContext();
  const idgram = await context.newPage();
  const cawgram = await context.newPage();
  await idgram.exposeFunction('__localWalletRequest', async ({ method, params = [] }) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [wallet.address];
    if (method === 'eth_signTypedData_v4') {
      assert.equal(params[0].toLowerCase(), wallet.address.toLowerCase());
      const typed = JSON.parse(params[1]);
      delete typed.types.EIP712Domain;
      assert.equal(BigInt(typed.domain.chainId), 31337n);
      return wallet.signTypedData(typed.domain, typed.types, typed.message);
    }
    if (method === 'eth_sendTransaction') {
      const tx = { ...params[0] };
      assert.equal(tx.from.toLowerCase(), wallet.address.toLowerCase());
      assert.equal(tx.to.toLowerCase(), state.profile.anchorAddress.toLowerCase());
      delete tx.from;
      return (await signer.sendTransaction(tx)).hash;
    }
    return rpc.send(method, params);
  });
  await idgram.addInitScript(() => { window.ethereum = { isMetaMask: true, request: args => window.__localWalletRequest(args), on() {}, removeListener() {} }; });
  await Promise.all([idgram.goto('http://127.0.0.1:5173/local.html'), cawgram.goto('http://127.0.0.1:5173/cawgram-local.html')]);
  await idgram.locator('#feed .post-card').first().waitFor();
  await cawgram.locator('#feed .card').first().waitFor();
  await idgram.locator('#connect-btn').click();
  const original = idgram.locator('#feed article[data-item-key^="post:"]');
  await original.getByRole('button', { name: /^ReCAW$/ }).waitFor({ state: 'visible' });
  await original.getByRole('button', { name: /^ReCAW$/ }).click();
  await idgram.locator('#feed .recaw-ref').waitFor({ timeout: 20000 });
  await cawgram.locator('#refresh').click();
  await cawgram.locator('#feed article[data-kind="recaw"]').waitFor();
  assert.match(await cawgram.locator('#feed article[data-kind="recaw"]').innerText(), /ふたつのSNSで読むテスト投稿/);
  await original.getByRole('button', { name: /^ReCAW済み/ }).click();
  await idgram.locator('#feed .recaw-ref').waitFor({ state: 'detached', timeout: 20000 });
  await cawgram.locator('#refresh').click();
  await cawgram.locator('#feed article[data-kind="recaw"]').waitFor({ state: 'detached' });
  assert.equal(await idgram.locator('#feed article[data-item-key^="recaw:"]').count(), 0);
  assert.equal(await cawgram.locator('#feed article[data-kind="recaw"]').count(), 0);
  assert.equal((await (await fetch('http://127.0.0.1:8787/v1/local/state')).json()).snapshot.recaws.length, 0);
  console.log(JSON.stringify({ result: 'PASS', chainId: 31337, checks: ['IDGRAM button creates a signed on-chain ReCAW', 'CAWGRAM displays the ReCAW after refresh', 'IDGRAM button cancels it on-chain', 'both screens hide the cancelled ReCAW after refresh'], wallet: 'Anvil development account only' }, null, 2));
} finally { await browser.close(); }
