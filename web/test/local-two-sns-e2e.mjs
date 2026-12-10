// SPDX-License-Identifier: AGPL-3.0-or-later
// Real browser + disposable local Anvil: no public chain, keys or network writes.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { Contract, HDNodeWallet, JsonRpcProvider, NonceManager } from 'ethers';
import { createBody, deriveWriteContext, signEnvelope } from '../src/protocol.mjs';

const origin = 'http://127.0.0.1:5173';
const provider = new JsonRpcProvider('http://127.0.0.1:8545', 31337, { staticNetwork: true, cacheTimeout: -1 });
assert.equal((await provider.getNetwork()).chainId, 31337n);
const dev = index => HDNodeWallet.fromPhrase('test test test test test test test test test test test junk', undefined, "m/44'/60'/0'/0/" + index).connect(provider);
const wallets = [dev(0), dev(1)];
const signers = wallets.map(wallet => new NonceManager(wallet));
async function getState() {
  const response = await fetch('http://127.0.0.1:8787/v1/local/state');
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.mode, 'LOCAL_ONLY');
  assert.equal(data.profile.chainId, 31337);
  return data;
}
async function send(account, kind, opts) {
  const { profile, snapshot } = await getState();
  const wallet = wallets[account - 1];
  const head = Number(BigInt(await provider.send('eth_blockNumber', [])));
  assert.equal(snapshot.asOfBlockNumber, head);
  const block = await provider.getBlock(head);
  const ctx = deriveWriteContext({ snapshot, chainId: 31337, nftContract: profile.nftContract, tokenId: String(account), owner: wallet.address, chainHead: head });
  const signed = await signEnvelope({ signer: wallet, chainId: 31337, nftContract: profile.nftContract, tokenId: BigInt(account), anchorAddress: profile.anchorAddress, owner: wallet.address, revision: ctx.revision, sequence: ctx.sequence, previousEventDigest: ctx.previousEventDigest, ownershipBlock: head, ownershipBlockHash: block.hash, blockTimestamp: block.timestamp, body: createBody(kind, { ...opts, createdAt: block.timestamp }), nonceBytes: crypto.getRandomValues(new Uint8Array(32)) });
  const anchor = new Contract(profile.anchorAddress, ['function publishEvent(address,uint256,uint64,bytes32,bytes)', 'function nextCommitIndex(address,uint256) view returns(uint64)'], signers[account - 1]);
  const index = await anchor.nextCommitIndex(profile.nftContract, BigInt(account));
  assert.equal((await (await anchor.publishEvent(profile.nftContract, account, index, signed.commitment, signed.envelopeBytes)).wait()).status, 1);
  const after = await getState();
  assert.equal(after.snapshot.anchors.find(x => x.eventCommitment === signed.commitment)?.admission, 'VALID_PENDING_FINALITY');
  return signed.commitment;
}
const initial = await getState();
assert.equal(initial.snapshot.anchors.length, 0, 'Use a fresh local chain');
const postId = await send(1, 'post.create', { text: 'ふたつのSNSで読むテスト投稿' });
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
try {
  const context = await browser.newContext();
  const idgram = await context.newPage();
  const cawgram = await context.newPage();
  await Promise.all([idgram.goto(origin + '/local.html'), cawgram.goto(origin + '/cawgram-local.html')]);
  await Promise.all([idgram.locator('#feed .post-card').first().waitFor(), cawgram.locator('#feed .card').first().waitFor()]);
  const post = postId.toLowerCase();
  async function check(expected) {
    const a = idgram.locator('#feed article[data-post-id="' + post + '"]');
    const b = cawgram.locator('#feed article[data-post-id="' + post + '"]');
    assert.equal(await a.count(), expected ? 2 : 1, 'IDGRAM card count');
    assert.equal(await b.count(), expected ? 2 : 1, 'CAWGRAM card count');
    assert.equal(await idgram.locator('#feed article[data-item-key^="recaw:"]').count(), expected, 'IDGRAM reCAW');
    assert.equal(await cawgram.locator('#feed article[data-kind="recaw"]').count(), expected, 'CAWGRAM reCAW');
    assert.match(await a.first().innerText(), /ふたつのSNSで読むテスト投稿/);
    assert.match(await b.first().innerText(), /ふたつのSNSで読むテスト投稿/);
    assert.match(await cawgram.locator('#status').innerText(), /QL1は未接続/);
  }
  async function refresh(page, selector) {
    const response = page.waitForResponse(r => r.url().includes('/api/v1/local/state') && r.status() === 200);
    await page.locator(selector).click();
    await response;
    await page.waitForFunction(() => !document.querySelector('#refresh-btn, #refresh').disabled);
  }
  await check(0);
  await send(2, 'post.recaw', { target: postId });
  await Promise.all([refresh(idgram, '#refresh-btn'), refresh(cawgram, '#refresh')]);
  await check(1);
  await cawgram.screenshot({ path: 'test/cawgram-local-preview.png', fullPage: true });
  await send(2, 'post.unrecaw', { target: postId });
  await Promise.all([refresh(idgram, '#refresh-btn'), refresh(cawgram, '#refresh')]);
  await check(0);
  // The local read-only screen must not continue showing stale data on failure.
  await cawgram.route('**/api/v1/local/state', route => route.abort());
  await cawgram.locator('#refresh').click();
  await cawgram.getByText('読み取り先を確認できません。ローカルの試験環境を確認してください。').waitFor();
  assert.equal(await cawgram.locator('#feed .card').count(), 0);
  console.log(JSON.stringify({ result: 'PASS', network: 'LOCAL_ONLY 31337', checks: ['post displayed by both screens', 'reCAW displayed by both screens', 'unrecaw removes it from both screens after refresh', 'CAWGRAM clears data when reader fails', 'QL1 correctly marked unavailable'] }, null, 2));
} finally { await browser.close(); }
