// SPDX-License-Identifier: AGPL-3.0-or-later
// The rehearsal testCAW tool (/rehearsal-token/), end to end, on a disposable
// local Anvil (chain 421018, NOT a fork). 42 Chain's testCAW runtime (TestCAW
// with its minter written in) is put at its real address, so the page runs
// unchanged and checks the real code hash. A stand-in for MetaMask forwards to
// Anvil, which sends for the selected wallet (impersonated).
//   (cd web && npm install)
//   anvil --chain-id 421018 --port 18547 &
//   node web/test/rehearsal-token-anvil-e2e.mjs
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Contract, JsonRpcProvider, Wallet, getAddress, keccak256, toBeHex } from 'ethers';
import { TOKEN, TOKEN_ABI, TOKEN_CODE_HASH } from '../src/rehearsal-token-core.mjs';
import { expectedRuntime } from '../src/names-trial-core.mjs';

const RPC = process.env.REHEARSAL_TOKEN_E2E_RPC || 'http://127.0.0.1:18547';
const provider = new JsonRpcProvider(RPC, 421018, { staticNetwork: true, cacheTimeout: -1 });
assert.match(await provider.send('web3_clientVersion', []), /^anvil\//i, 'only a local Anvil');
assert.equal(BigInt(await provider.send('eth_chainId', [])), 421018n);
const E = 10n ** 18n;

// 42 Chain's testCAW: the recorded runtime (web/src/names-trial-artifacts.json, the code that was
// placed) with its minter (the owner's wallet) in the immutable. Not this build's out/: the license
// line in TestCAW.sol changed after it was placed, so a new build differs in the metadata hash.
// names-trial-artifacts.mjs --check (CI) holds the record to this build except that hash.
const MINTER = '0x2493c525577701eA4833dE6D08d7e86405B54200';
const record = JSON.parse(await readFile(new URL('../src/names-trial-artifacts.json', import.meta.url), 'utf8'));
const runtime = expectedRuntime(record.token, MINTER);
assert.equal(keccak256(runtime), TOKEN_CODE_HASH, 'the same code as 42 Chain\'s testCAW');
await provider.send('anvil_setCode', [TOKEN, runtime]);
const other = Wallet.createRandom().address;
for (const who of [MINTER, other]) {
  await provider.send('anvil_setBalance', [who, toBeHex(10n * E)]);
  await provider.send('anvil_impersonateAccount', [who]);
}
const token = new Contract(TOKEN, TOKEN_ABI, provider);

const out = join(await mkdtemp(join(tmpdir(), 'rehearsal-token-e2e-')), 'rehearsal-token.js');
await build({ entryPoints: [fileURLToPath(new URL('../src/rehearsal-token.mjs', import.meta.url))], bundle: true, format: 'esm',
  outfile: out, logLevel: 'error' });
const code = await readFile(out, 'utf8');
const ids = [...(await readFile(new URL('../../indexer/real-post-trial/rehearsal-token.html', import.meta.url), 'utf8'))
  .matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
class Element {
  constructor(id = '') { Object.assign(this, { id, value: '', checked: false, disabled: false, textContent: '', dataset: {}, events: {} }); }
  addEventListener(name, fn) { this.events[name] = fn; }
  async fire(name) { return this.events[name]?.({ target: this }); }
}
let selected = MINTER;
const ethereum = { on() {}, request: ({ method, params = [] }) =>
  (['eth_requestAccounts', 'eth_accounts'].includes(method) ? Promise.resolve([selected.toLowerCase()]) : provider.send(method, params)) };
async function openPage() {
  const els = Object.fromEntries(ids.map((id) => [id, new Element(id)]));
  els.amount.value = '2,100,000';
  vm.runInNewContext(code, { window: { ethereum }, document: { getElementById: (id) => els[id] }, location: { reload() {} },
    console, setTimeout, clearTimeout, TextEncoder, TextDecoder, Uint8Array, URL, crypto: globalThis.crypto, fetch: globalThis.fetch },
  { timeout: 20000 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  return els;
}

// A wallet that is not testCAW's minter: told so, the button never sends.
selected = other;
let page = await openPage();
await page.connect.fire('click');
assert.equal(page.status.dataset.kind, 'error');
assert.match(page.status.textContent, /testCAW を作れません/);

// testCAW's own wallet: bad input is refused before anything is sent, then 2,100,000 go to the rehearsal wallet.
selected = MINTER;
const to = Wallet.createRandom().address;
page = await openPage();
await page.connect.fire('click');
assert.equal(page.status.dataset.kind, 'ok', page.status.textContent);
assert.equal(page.go.disabled, true, 'not before the confirmation is ticked');
page.ack.checked = true; await page.ack.fire('change');
assert.equal(page.go.disabled, false);
const nonce = await provider.getTransactionCount(MINTER, 'latest');
page.to.value = '0x1234';
await page.go.fire('click');
assert.match(page.status.textContent, /住所/);
page.to.value = '0x000000000000000000000000000000000000dEaD';
await page.go.fire('click');
assert.match(page.status.textContent, /渡せません/);
page.to.value = to; page.amount.value = '0';
await page.go.fire('click');
assert.match(page.status.textContent, /1 から 100,000,000/);
assert.equal(await provider.getTransactionCount(MINTER, 'latest'), nonce, 'nothing sent for bad input');
page.amount.value = '2,100,000';
await page.go.fire('click');
assert.equal(page.status.dataset.kind, 'ok', page.status.textContent);
assert.equal(await token.balanceOf(to), 2_100_000n * E);
assert.equal(page.ack.checked, false, 'the confirmation is cleared after a send');
assert.match(page.transaction.textContent, /^取引：0x[0-9a-f]{64}$/);
assert.equal(getAddress(await token.minter()), MINTER);
console.log('PASS: the testCAW tool made 2,100,000 testCAW for a rehearsal wallet on Anvil, and refused another wallet and bad input.');
