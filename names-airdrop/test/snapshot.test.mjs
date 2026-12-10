// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { AbiCoder, toBeHex } from 'ethers';
import { QL1_NAMES, SnapshotError, cardName, isContractCode, snapshotQl1 } from '../src/snapshot.mjs';

const abi = AbiCoder.defaultAbiCoder();
const card = (name) => 'data:application/json;base64,' + btoa(JSON.stringify({ name, description: 'CAW NAMEs', image: 'x' }));
const WALLET = '0x' + 'aa'.repeat(20);
const SAFE = '0x' + 'bb'.repeat(20);
const DELEGATED = '0x' + 'cc'.repeat(20);

/** A QL1 node at one block, with three names. */
function fakeRpc({ chainId = 766, block = 13_600_000, failGetCode = false } = {}) {
  const names = { 1: ['elonmusk', WALLET], 2: ['safename', SAFE], 3: ['123456789012345678901234567890123456789012345678901', DELEGATED] };
  const seen = [];
  const answer = ({ method, params }) => {
    seen.push({ method, params });
    if (method === 'eth_chainId') return toBeHex(chainId);
    if (method === 'eth_blockNumber') return toBeHex(block);
    if (method === 'eth_getBlockByNumber') return { hash: '0x' + '12'.repeat(32), timestamp: toBeHex(1_790_000_000) };
    if (method === 'eth_call') {
      assert.equal(params[0].to, QL1_NAMES);
      assert.equal(params[1], toBeHex(block), 'every read is at the snapshot block');
      const data = params[0].data;
      if (data === '0x18160ddd') return abi.encode(['uint256'], [3]);
      const id = Number(BigInt('0x' + data.slice(10)));
      if (data.startsWith('0xc87b56dd')) return abi.encode(['string'], [card(names[id][0])]);
      if (data.startsWith('0x6352211e')) return abi.encode(['address'], [names[id][1]]);
    }
    if (method === 'eth_getCode') {
      if (failGetCode) throw new Error('missing trie node');
      assert.equal(params[1], toBeHex(block));
      if (params[0].toLowerCase() === SAFE) return '0x6080604052';
      if (params[0].toLowerCase() === DELEGATED) return '0xef0100' + 'dd'.repeat(20);
      return '0x';
    }
    throw new Error('unexpected ' + method);
  };
  return {
    seen,
    async call(method, params = []) { return answer({ method, params }); },
    async batch(calls) { return calls.map(answer); }
  };
}

test('reads every name, its owner and the owner type at one block', async () => {
  const rpc = fakeRpc();
  const s = await snapshotQl1(rpc, { block: 13_600_000 });
  assert.equal(s.block, 13_600_000);
  assert.equal(s.blockTime, 1_790_000_000);
  assert.deepEqual(s.entries.map((e) => [e.tokenId, e.name, e.ownerIsContract]), [
    [1, 'elonmusk', false],
    [2, 'safename', true],
    [3, '123456789012345678901234567890123456789012345678901', false]
  ]);
  assert.equal(rpc.seen.filter((c) => c.method === 'eth_getCode').length, 3, 'one code read per owner');
});

test('uses the latest block when none is given', async () => {
  const s = await snapshotQl1(fakeRpc({ block: 777 }));
  assert.equal(s.block, 777);
});

test('refuses another chain, and fails when old state cannot be read', async () => {
  await assert.rejects(snapshotQl1(fakeRpc({ chainId: 1 })), SnapshotError);
  await assert.rejects(snapshotQl1(fakeRpc({ failGetCode: true }), { block: 13_600_000 }), /missing trie node/);
});

test('code means a contract, except an EIP-7702 delegation', () => {
  assert.equal(isContractCode('0x'), false);
  assert.equal(isContractCode('0x6080'), true);
  assert.equal(isContractCode('0xef0100' + 'ab'.repeat(20)), false);
  assert.equal(isContractCode('0xef0100' + 'ab'.repeat(21)), true);
});

test('reads the name exactly as the card has it', () => {
  assert.equal(cardName(card('caw')), 'caw');
  assert.equal(cardName(card('With_Upper')), 'With_Upper');
  assert.equal(cardName('data:application/json;base64,!!'), null);
  assert.equal(cardName('https://example.com'), null);
});
