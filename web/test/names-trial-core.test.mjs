// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getCreateAddress } from 'ethers';
import {
  NAME, SETTLE_SECONDS, attemptVerdict, expectedRuntime, findCreated, findCreationBlock, networkProfile, sameCode, wholePriceOf
} from '../src/names-trial-core.mjs';

const artifacts = JSON.parse(readFileSync(new URL('../src/names-trial-artifacts.json', import.meta.url), 'utf8'));
const ME = '0x2493c525577701eA4833dE6D08d7e86405B54200';
const OTHER = '0x' + '11'.repeat(20);

test('the price table shown on the page is the CawNames table', () => {
  assert.equal(wholePriceOf(1), 1_000_000_000_000n);
  assert.equal(wholePriceOf(2), 240_000_000_000n);
  assert.equal(wholePriceOf(3), 60_000_000_000n);
  assert.equal(wholePriceOf(4), 6_000_000_000n);
  assert.equal(wholePriceOf(5), 200_000_000n);
  assert.equal(wholePriceOf(6), 20_000_000n);
  assert.equal(wholePriceOf(7), 10_000_000n);
  for (const length of [8, 9, 32]) assert.equal(wholePriceOf(length), 1_000_000n);
  for (const length of [0, 33, 1.5, -1]) assert.throws(() => wholePriceOf(length));
  assert.equal(NAME.test('mineoshi'), true);
  for (const name of ['', 'Mineoshi', 'mine oshi', 'a'.repeat(33), 'ｍ']) assert.equal(NAME.test(name), false);
});

test('expected code: the compiled runtime with the immutable address written in', () => {
  const token = expectedRuntime(artifacts.token, ME);
  assert.equal(token.length, artifacts.token.runtime.length);
  assert.notEqual(token, artifacts.token.runtime);
  for (const { start } of artifacts.token.immutables) {
    assert.equal(token.slice(2 + start * 2, 2 + (start + 32) * 2), '0'.repeat(24) + ME.slice(2).toLowerCase());
  }
  assert.notEqual(expectedRuntime(artifacts.token, OTHER), token);
  assert.equal(expectedRuntime(artifacts.anchor), artifacts.anchor.runtime);
  assert.throws(() => expectedRuntime(artifacts.names), /immutable/);
  assert.throws(() => expectedRuntime(artifacts.names, '0x1234'), /immutable/);
  assert.equal(sameCode(token.toUpperCase().replace('0X', '0x'), token), true);
  assert.equal(sameCode('0x', '0x'), false);
  assert.equal(sameCode(null, token), false);
});

test('the contracts the page places are the trial ones', () => {
  assert.equal(artifacts.token.contract, 'TestCAW');
  assert.equal(artifacts.names.contract, 'TrialCawNames');
  assert.equal(artifacts.anchor.contract, 'CAWDBPAnchorV2');
  assert.deepEqual(artifacts.names.abi.find((x) => x.type === 'constructor').inputs.map((i) => i.type), ['address', 'string']);
  assert.deepEqual(artifacts.anchor.abi.find((x) => x.type === 'constructor').inputs.map((i) => i.type), ['address[]']);
  assert.equal(artifacts.token.abi.find((x) => x.type === 'constructor').inputs.length, 0);
});

test('finds a contract this account created, by code, without sending anything', async () => {
  const expected = expectedRuntime(artifacts.token, ME);
  const placedAt = getCreateAddress({ from: ME, nonce: 7 });
  const asked = [];
  const getCode = async (address) => { asked.push(address); return address === placedAt ? expected : address === getCreateAddress({ from: ME, nonce: 6 }) ? '0x6000' : '0x'; };
  assert.deepEqual(await findCreated({ getCode, from: ME, fromNonce: 5, toNonce: 9, expected }), { address: placedAt, nonce: 7 });
  assert.deepEqual(asked, [5, 6, 7].map((nonce) => getCreateAddress({ from: ME, nonce })));
  assert.equal(await findCreated({ getCode, from: ME, fromNonce: 8, toNonce: 12, expected }), null);
  assert.equal(await findCreated({ getCode, from: ME, fromNonce: 5, toNonce: 7, expected }), null);
  assert.equal(await findCreated({ getCode, from: OTHER, fromNonce: 5, toNonce: 9, expected }), null);
  // Bounded: never more than `limit` look-ups.
  asked.length = 0;
  await findCreated({ getCode, from: ME, fromNonce: 100, toNonce: 10_000, expected, limit: 4 });
  assert.equal(asked.length, 4);
});

test('a step is sent again only when it is certain nothing is on its way', () => {
  const attempt = { nonce: 10, at: 1000, hash: null };
  const base = { attempt, done: false, latestNonce: 10, pendingNonce: 10, now: 1010 };
  assert.equal(attemptVerdict({ ...base, done: true }), 'done');
  assert.equal(attemptVerdict({ ...base, attempt: null }), 'retry');
  // Just asked the wallet: wait, even though nothing is visible yet.
  assert.equal(attemptVerdict(base), 'wait');
  assert.equal(attemptVerdict({ ...base, now: 1000 + SETTLE_SECONDS - 1 }), 'wait');
  assert.equal(attemptVerdict({ ...base, now: 1000 + SETTLE_SECONDS }), 'retry');
  // Something of this account is in the queue: wait however long it takes.
  assert.equal(attemptVerdict({ ...base, pendingNonce: 11, now: 99_999 }), 'wait');
  // Known transaction without a receipt yet.
  assert.equal(attemptVerdict({ ...base, attempt: { ...attempt, hash: '0xabc' }, known: true, now: 99_999 }), 'wait');
  // On chain but failed.
  assert.equal(attemptVerdict({ ...base, receipt: { status: 0 }, latestNonce: 11, pendingNonce: 11 }), 'failed');
  // On chain and succeeded, but the result is not readable yet.
  assert.equal(attemptVerdict({ ...base, receipt: { status: 1 }, latestNonce: 11, pendingNonce: 11 }), 'wait');
  // The nonce was used and the step's result is not there: it was something else, or it failed.
  assert.equal(attemptVerdict({ ...base, latestNonce: 11, pendingNonce: 11 }), 'retry');
});

test('the Indexer profile appears only when the anchor and the names are placed with known blocks', () => {
  const names = { address: '0x' + 'aa'.repeat(20), block: 4400000, codeHash: '0x' + '01'.repeat(32) };
  const anchor = { address: '0x' + 'bb'.repeat(20), block: 4400005, codeHash: '0x' + '02'.repeat(32) };
  const args = { chainId: 421018, genesisBlockHash: '0x' + 'cd'.repeat(32) };
  assert.equal(networkProfile({ ...args, record: {} }), null);
  assert.equal(networkProfile({ ...args, record: { names } }), null);
  assert.equal(networkProfile({ ...args, record: { names, anchor: { ...anchor, block: null } } }), null);
  assert.deepEqual(networkProfile({ ...args, record: { names, anchor } }), {
    chainId: 421018, genesisBlockHash: args.genesisBlockHash,
    anchorAddress: anchor.address, anchorDeploymentBlock: 4400005, anchorRuntimeCodeHash: anchor.codeHash,
    collections: [{ address: names.address, deploymentBlock: 4400000, runtimeCodeHash: names.codeHash }],
    chunkSize: 400, maxBlockCount: 4000, confirmations: 0
  });
});

test('finds the block a contract appeared in, or gives up without guessing', async () => {
  for (const created of [100, 101, 137, 199, 200]) {
    let asked = 0;
    const hasCodeAt = async (number) => { asked++; return number >= created; };
    assert.equal(await findCreationBlock({ hasCodeAt, from: 100, to: 200 }), created);
    assert.ok(asked <= 9);
  }
  // Not there at the end of the range, a node without old state, or a bad range.
  assert.equal(await findCreationBlock({ hasCodeAt: async () => false, from: 100, to: 200 }), null);
  assert.equal(await findCreationBlock({ hasCodeAt: async (n) => { if (n < 200) throw new Error('missing trie node'); return true; }, from: 100, to: 200 }), null);
  assert.equal(await findCreationBlock({ hasCodeAt: async () => true, from: 300, to: 200 }), null);
  assert.equal(await findCreationBlock({ hasCodeAt: async () => true, from: null, to: 200 }), null);
});
