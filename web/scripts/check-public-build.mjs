// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFile, readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import path from 'node:path';
const root = path.resolve('dist');
async function files(dir) {
  return (await Promise.all((await readdir(dir, { withFileTypes: true })).map(d => d.isDirectory() ? files(path.join(dir, d.name)) : path.join(dir, d.name)))).flat();
}
const paths = await files(root);
assert(paths.some(p => p === path.join(root, 'index.html')));
assert(!paths.some(p => /local\.html|\.map$|\.env|network-profile|\.sol$/.test(p)), 'development files leaked');
const html = await readFile(path.join(root, 'index.html'), 'utf8');
assert(html.includes('42GRAM') && html.includes('デモモード') && html.includes('未接続'));
const js = (await Promise.all(paths.filter(p => p.endsWith('.js')).map(p => readFile(p, 'utf8')))).join('\n');
for (const forbidden of ['127.0.0.1', 'localhost', 'eth_requestAccounts', 'signTypedData', 'wallet_addEthereumChain', 'publishEvent', '/api/v1/', 'window.ethereum']) {
  assert(!js.includes(forbidden), 'public bundle contains ' + forbidden);
}
assert(!/innerHTML|insertAdjacentHTML|eval\(/.test(js), 'unsafe DOM rendering');
console.log('Public artifact verified: no local chain entry, wallet SDK, RPC endpoint, source maps or unsafe HTML rendering.');
