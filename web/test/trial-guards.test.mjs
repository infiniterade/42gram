// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { gapVerdict, pendingVerdict, MAX_LAG, SETTLE_SECONDS } from '../src/trial-guards.mjs';

const NFT = '0x' + '11'.repeat(20), ANCHOR = '0x' + '22'.repeat(20);
function chain(logsByAddress = {}) {
  const calls = [];
  const send = async (method, params) => { calls.push([method, params[0]]); return logsByAddress[params[0].address] ?? []; };
  return { send, calls };
}

test('a short lag is accepted only when the NFT and the Anchor were silent in between', async () => {
  const quiet = chain();
  assert.equal(await gapVerdict({ send: quiet.send, asOf: 100, head: 100, addresses: [NFT, ANCHOR] }), 'ok');
  assert.equal(quiet.calls.length, 0);
  assert.equal(await gapVerdict({ send: quiet.send, asOf: 100, head: 103, addresses: [NFT, ANCHOR] }), 'ok');
  // Exactly the blocks after the snapshot, up to the head, for both contracts.
  assert.deepEqual(quiet.calls, [
    ['eth_getLogs', { address: NFT, fromBlock: '0x65', toBlock: '0x67' }],
    ['eth_getLogs', { address: ANCHOR, fromBlock: '0x65', toBlock: '0x67' }]]);
  assert.equal(await gapVerdict({ send: quiet.send, asOf: 100, head: 100 + MAX_LAG, addresses: [NFT, ANCHOR] }), 'ok');
  assert.equal(await gapVerdict({ send: quiet.send, asOf: 100, head: 101 + MAX_LAG, addresses: [NFT, ANCHOR] }), 'too-far');
  assert.equal(await gapVerdict({ send: quiet.send, asOf: 100, head: 99, addresses: [NFT, ANCHOR] }), 'wallet-behind');
  for (const busy of [NFT, ANCHOR]) {
    assert.equal(await gapVerdict({ send: chain({ [busy]: [{ blockNumber: '0x66' }] }).send, asOf: 100, head: 103, addresses: [NFT, ANCHOR] }), 'activity');
  }
  await assert.rejects(gapVerdict({ send: async () => null, asOf: 100, head: 101, addresses: [NFT] }), /INVALID_LOGS_RESPONSE/);
  await assert.rejects(gapVerdict({ send: quiet.send, asOf: NaN, head: 101, addresses: [NFT] }), /INVALID_BLOCK_NUMBERS/);
});

test('an unconfirmed send is released only when its outcome is certain', () => {
  const now = 1_000_000_000, old = now - (SETTLE_SECONDS + 1) * 1000, fresh = now - 5000;
  const base = { pending: { hash: '0xaa', nonce: 7, index: '3', sentAt: old }, indexed: null, receipt: null, known: false,
    latestNonce: 7, pendingNonce: 7, chainIndex: 3n, now };
  const verdict = (changes) => pendingVerdict({ ...base, ...changes });
  // The Indexer has it: settled, whatever else is known.
  assert.equal(verdict({ indexed: { admission: 'VALID_PENDING_FINALITY' }, chainIndex: 4n }), 'recorded');
  // Mined and reverted: nothing recorded. Mined and successful but not indexed yet: wait.
  assert.equal(verdict({ receipt: { status: 0 }, known: true }), 'failed');
  assert.equal(verdict({ receipt: { status: 1 }, known: true, chainIndex: 4n }), 'wait');
  // Still in the mempool.
  assert.equal(verdict({ known: true }), 'wait');
  // The commit index moved: something landed, so never call it unsent.
  assert.equal(verdict({ chainIndex: 4n, latestNonce: 8, pendingNonce: 8 }), 'wait');
  // Its nonce was used by another transaction and the history did not move.
  assert.equal(verdict({ latestNonce: 8, pendingNonce: 8 }), 'replaced');
  // Nothing waiting, history unchanged, and enough time has passed.
  assert.equal(verdict({}), 'not-sent');
  assert.equal(verdict({ pending: { ...base.pending, sentAt: fresh } }), 'wait');
  assert.equal(verdict({ pendingNonce: 8 }), 'wait');
  // The wallet never answered (no transaction ID).
  const noHash = { index: '3', sentAt: old };
  assert.equal(verdict({ pending: noHash }), 'not-sent');
  assert.equal(verdict({ pending: noHash, latestNonce: 8, pendingNonce: 8, chainIndex: 4n }), 'wait');
  assert.equal(verdict({ pending: { ...noHash, sentAt: fresh } }), 'wait');
  // A record without the commit index (written by the earlier version) is never guessed.
  assert.equal(verdict({ pending: { hash: '0xaa' } }), 'wait');
  assert.equal(verdict({ pending: { hash: '0xaa' }, indexed: { admission: 'VALID_PENDING_FINALITY' } }), 'recorded');
});
