// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { forwardRead, rejectReason } from '../real-post-trial/chain-reads.mjs';

const ANCHOR = '0x24e81e8c67B67F7f9821523e015b9d78115826AB';
const NFT = '0x2c18e5b70723C345E02aB5937F8CF75d54DAe556';
const OTHER = '0x' + '11'.repeat(20);
const ok = (method, params) => assert.equal(rejectReason({ jsonrpc: '2.0', id: 1, method, params }, [ANCHOR, NFT]), null, method);
const no = (method, params) => assert.notEqual(rejectReason({ jsonrpc: '2.0', id: 1, method, params }, [ANCHOR, NFT]), null, method + ' ' + JSON.stringify(params));

test('passes on the reads the writing pages need', () => {
  ok('eth_chainId', []); ok('eth_blockNumber', []); ok('eth_gasPrice', []); ok('eth_maxPriorityFeePerGas', []);
  ok('eth_getBlockByNumber', ['0x0', false]); ok('eth_getBlockByNumber', ['latest', false]); ok('eth_getBlockByNumber', ['0x42fa1c', false]);
  ok('eth_getCode', [NFT, 'latest']); ok('eth_getCode', [OTHER, 'latest']);
  ok('eth_getTransactionCount', [OTHER, 'pending']);
  ok('eth_getTransactionReceipt', ['0x' + 'ab'.repeat(32)]); ok('eth_getTransactionByHash', ['0x' + 'ab'.repeat(32)]);
  ok('eth_call', [{ to: NFT, data: '0x6352211e' + '0'.repeat(64) }, 'latest']);
  ok('eth_call', [{ to: ANCHOR.toLowerCase(), data: '0x1234', from: OTHER }, 'latest']);
  ok('eth_estimateGas', [{ to: ANCHOR, data: '0x1234', from: OTHER }]);
  ok('eth_getLogs', [{ address: [NFT, ANCHOR], fromBlock: '0x10', toBlock: '0x1a' }]);
});

test('refuses anything that sends, signs, or reads other contracts', () => {
  for (const method of ['eth_sendTransaction', 'eth_sendRawTransaction', 'eth_sign', 'eth_signTypedData_v4', 'personal_sign',
    'eth_accounts', 'debug_traceTransaction', 'admin_peers', 'anvil_setBalance', 'evm_mine', 'eth_subscribe']) no(method, []);
  no('eth_call', [{ to: OTHER, data: '0x' }, 'latest']);
  no('eth_call', [{ to: NFT, data: '0x', value: '0x1' }, 'latest']);
  no('eth_call', [{ to: NFT, data: '0x', stateOverride: {} }, 'latest']);
  no('eth_estimateGas', [{ to: OTHER, data: '0x' }]);
  no('eth_getLogs', [{ address: OTHER, fromBlock: '0x1', toBlock: '0x2' }]);
  no('eth_getLogs', [{ address: NFT, fromBlock: '0x1', toBlock: '0x5000' }]);
  no('eth_getLogs', [{ address: NFT, fromBlock: '0x5', toBlock: '0x1' }]);
  no('eth_getLogs', [{ address: NFT, fromBlock: 'earliest', toBlock: 'latest' }]);
  no('eth_getBlockByNumber', ['latest', true]);
  no('eth_getCode', ['0x1234', 'latest']);
  no('eth_blockNumber', ['x']);
  assert.notEqual(rejectReason(null, [NFT]), null);
  assert.notEqual(rejectReason([{ method: 'eth_blockNumber' }], [NFT]), null);
});

test('forwards only allowed requests, with the page id, and nothing else', async () => {
  const seen = [];
  const fetcher = async (url, init) => {
    seen.push([url, JSON.parse(init.body)]);
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result: '0x2a', extra: 'dropped' }) };
  };
  const answer = await forwardRead({ jsonrpc: '2.0', id: 7, method: 'eth_blockNumber', params: [] }, { endpoint: 'https://rpc.example', contracts: [NFT], fetcher });
  assert.deepEqual(answer, { jsonrpc: '2.0', id: 7, result: '0x2a' });
  assert.deepEqual(seen, [['https://rpc.example', { jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }]]);
  const refused = await forwardRead({ jsonrpc: '2.0', id: 8, method: 'eth_sendRawTransaction', params: ['0x00'] }, { endpoint: 'https://rpc.example', contracts: [NFT], fetcher });
  assert.equal(refused.error.code, -32601);
  assert.equal(seen.length, 1);
  const reverted = await forwardRead({ jsonrpc: '2.0', id: 9, method: 'eth_estimateGas', params: [{ to: NFT, data: '0x' }] },
    { endpoint: 'https://rpc.example', contracts: [NFT], fetcher: async () => ({ ok: true, json: async () => ({ error: { code: 3, message: 'execution reverted', data: '0x08c379a0' } }) }) });
  assert.deepEqual(reverted, { jsonrpc: '2.0', id: 9, error: { code: 3, message: 'execution reverted', data: '0x08c379a0' } });
  const down = await forwardRead({ jsonrpc: '2.0', id: 10, method: 'eth_blockNumber', params: [] },
    { endpoint: 'https://rpc.example', contracts: [NFT], fetcher: async () => { throw new Error('offline'); } });
  assert.equal(down.error.code, -32000);
});
