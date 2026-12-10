// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHeaderReader } from '../real-post-trial/batch-headers.mjs';
test('batch headers are ordered by request identity and grouped within limits', async () => {
  let calls = 0;
  const fetcher = async (_url, options) => {
    calls++;
    const items = JSON.parse(options.body);
    return { ok: true, json: async () => items.map(i => ({ jsonrpc: '2.0', id: i.id, result: { number: i.params[0] } })).reverse() };
  };
  const read = makeHeaderReader('https://example.invalid', { fetcher, batchSize: 2, concurrency: 2 });
  assert.deepEqual((await read(4, 8)).map(x => x.number), ['0x4', '0x5', '0x6', '0x7', '0x8']);
  assert.equal(calls, 3);
});
test('batch headers fail closed for missing or duplicated responses', async () => {
  for (const data of [[{ jsonrpc: '2.0', id: 1, result: {} }], [{ jsonrpc: '2.0', id: 1, result: {} }, { jsonrpc: '2.0', id: 1, result: {} }]]) {
    const read = makeHeaderReader('https://example.invalid', { fetcher: async () => ({ ok: true, json: async () => data }) });
    await assert.rejects(() => read(1, 2), error => error.code === 'SOURCE_UNAVAILABLE');
  }
});
