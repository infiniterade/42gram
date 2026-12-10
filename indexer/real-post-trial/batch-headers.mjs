// SPDX-License-Identifier: AGPL-3.0-or-later
// Read-only experimental transport. Never forwards wallet methods or submits transactions.
import { VerificationError } from '../src/core.mjs';
const bad = () => { throw new VerificationError('SOURCE_UNAVAILABLE', 'incomplete or invalid header batch'); };
export function makeHeaderReader(url, { fetcher = fetch, batchSize = 100, concurrency = 4 } = {}) {
  if (!/^https:\/\//i.test(url) || !Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100 || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4) throw new Error('INVALID_BATCH_SETTINGS');
  return async (start, end) => {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end - start >= 1000) bad();
    const result = new Array(end - start + 1), groups = [];
    for (let first = start; first <= end; first += batchSize) groups.push([first, Math.min(end, first + batchSize - 1)]);
    for (let cursor = 0; cursor < groups.length; cursor += concurrency) {
      await Promise.all(groups.slice(cursor, cursor + concurrency).map(async ([first, last]) => {
        const body = Array.from({ length: last - first + 1 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'eth_getBlockByNumber', params: ['0x' + (first + i).toString(16), false] }));
        const response = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
        if (!response.ok) bad();
        const data = await response.json();
        if (!Array.isArray(data) || data.length !== body.length) bad();
        const seen = new Set();
        for (const item of data) {
          if (item?.jsonrpc !== '2.0' || !Number.isInteger(item.id) || item.id < 1 || item.id > body.length || seen.has(item.id) || item.error || !item.result) bad();
          seen.add(item.id);
          result[first - start + item.id - 1] = item.result;
        }
      }));
    }
    if (result.some(x => !x)) bad();
    return result;
  };
}
