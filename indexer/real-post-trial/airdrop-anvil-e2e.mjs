// SPDX-License-Identifier: AGPL-3.0-or-later
// Rehearsal of the delivery trial page (/airdrop/) on a disposable local Anvil
// (chain 421018, NOT a fork, never connected to Infinite Drive): the bundled
// page runs with a stand-in for MetaMask that forwards to Anvil's unlocked
// development account, and goes through every step from the first click,
// including a reload half way. The page is bundled with the Anvil chain's
// genesis and testCAW in place of Infinite Drive's.
//   anvil --chain-id 421018 --port 18546 --gas-limit 10000000 &   (Infinite Drive's block gas limit)   (forge build first; npm install in web/ and indexer/)
//   node indexer/real-post-trial/airdrop-anvil-e2e.mjs
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Contract, ContractFactory, JsonRpcProvider, keccak256 } from 'ethers';
import { build } from '../../web/node_modules/esbuild/lib/main.js';

const RPC = process.env.AIRDROP_E2E_RPC || 'http://127.0.0.1:18546';
const provider = new JsonRpcProvider(RPC, 421018, { staticNetwork: true, cacheTimeout: -1 });
assert.match(await provider.send('web3_clientVersion', []), /^anvil\//i, 'only a local Anvil');
assert.equal(BigInt(await provider.send('eth_chainId', [])), 421018n);
const [me] = await provider.send('eth_accounts', []);
const signer = await provider.getSigner(me);

// testCAW on Anvil, placed by the development account (its minter).
const testCaw = JSON.parse(await readFile(new URL('../../out/TestCAW.sol/TestCAW.json', import.meta.url), 'utf8'));
const token = await new ContractFactory(testCaw.abi, testCaw.bytecode.object, signer).deploy();
await token.waitForDeployment();
const tokenAddress = await token.getAddress();
const genesis = (await provider.send('eth_getBlockByNumber', ['0x0', false])).hash;

// Bundle the page with the Anvil constants in place of names-trial-contracts.mjs.
const dir = await mkdtemp(join(tmpdir(), 'airdrop-e2e-'));
const constants = join(dir, 'constants.mjs');
await writeFile(constants, 'export const NAMES_TRIAL = Object.freeze(' + JSON.stringify({
  genesis, token: tokenAddress, tokenCodeHash: keccak256(await provider.getCode(tokenAddress))
}).replace(/}$/, ', chainId: 421018n })') + ';\n');
const out = join(dir, 'airdrop.js');
await build({
  entryPoints: [fileURLToPath(new URL('../../web/src/names-airdrop-trial.mjs', import.meta.url))], bundle: true, format: 'esm',
  outfile: out, logLevel: 'error',
  plugins: [{ name: 'anvil-constants', setup(b) { b.onResolve({ filter: /names-trial-contracts\.mjs$/ }, () => ({ path: constants })); } }]
});
const code = (await readFile(out, 'utf8')).replace(/^export \{[^}]*\};?\s*$/m, '');

// A tiny page: the elements the script uses.
class Element {
  constructor(id = '') { Object.assign(this, { id, value: '', checked: false, disabled: false, hidden: false, src: '', textContent: '', className: '', dataset: {}, children: [], events: {} }); }
  addEventListener(name, fn) { this.events[name] = fn; }
  replaceChildren(...items) { this.children = items; }
  append(...items) { this.children.push(...items); }
  async click() { return this.events.click?.({ target: this }); }
  change() { return this.events.change?.({ target: this }); }
}
const ids = ['switch-network', 'connect', 'top-status', 'account', 'mine', 'gas-limit', 'steps', 'confirm-text', 'ack', 'go', 'check',
  'status', 'transaction', 'fees', 'fee-total', 'estimate', 'card', 'record-box', 'record', 'copy-record'];
const store = new Map();
const ethereum = { on() {}, request: ({ method, params = [] }) => provider.send(method, params) };

function openPage() {
  const els = Object.fromEntries(ids.map((id) => [id, new Element(id)]));
  const ctx = {
    window: { ethereum }, document: { getElementById: (id) => els[id], createElement: () => new Element() },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) },
    navigator: {}, location: { reload() {} }, atob, btoa, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, URL, console, setTimeout, clearTimeout,
    crypto: globalThis.crypto, fetch: globalThis.fetch
  };
  vm.runInNewContext(code, ctx, { timeout: 20000 });
  return els;
}
const stepState = (els) => els.steps.children.map((li) => li.dataset.state || '-').join(' ');

let els = openPage();
await els.connect.click();
assert.equal(els.account.textContent.toLowerCase(), me.toLowerCase());
const total = els.steps.children.length;
assert.equal(total, 9, 'four steps, then five batches of 60');
assert.equal(stepState(els), 'next' + ' -'.repeat(total - 1));
const gas = [];
for (let i = 0; i < total; i++) {
  if (i === 4) {
    // Reload half way: everything is read back from the chain.
    els = openPage();
    await els.connect.click();
    assert.equal(stepState(els), 'done done done done next - - - -', 'after a reload the page knows what is done');
  }
  els.ack.checked = true; els.ack.change();
  assert.equal(els.go.disabled, false, 'step ' + (i + 1) + ' can be confirmed: ' + els.status.textContent);
  await els.go.click();
  assert.equal(els.status.dataset.kind, 'ok', 'step ' + (i + 1) + ': ' + els.status.textContent);
}
assert.equal(stepState(els), 'done'.concat(' done'.repeat(total - 1)));
assert.equal(els['confirm-text'].textContent.startsWith('すべて終わりました'), true);
const record = JSON.parse(els.record.value);
assert.deepEqual(Object.keys(record.steps), ['launcher', 'token', 'approve', 'launch', 'batch1', 'batch2', 'batch3', 'batch4', 'batch5']);

// Check the result on chain, independently of the page.
const artifacts = JSON.parse(await readFile(new URL('../../web/src/names-trial-artifacts.json', import.meta.url), 'utf8'));
const trial = JSON.parse(await readFile(new URL('../../web/src/names-airdrop-trial.json', import.meta.url), 'utf8'));
const names = new Contract(record.namesV2, artifacts.namesV2.abi, provider);
assert.equal(await names.name(), 'CAW NAME TEST V2');
assert.equal(await names.airdropped(), 300n);
assert.equal(await names.mintOpen(), true);
assert.equal((await names.ownerOf(1)).toLowerCase(), me.toLowerCase());
assert.equal(await names.nameOf(2), 'donaldtrump');
for (const d of trial.batches.flat()) assert.equal((await names.ownerOf(d.tokenId)).toLowerCase(), d.owner.toLowerCase());
assert.equal(await token.balanceOf('0x000000000000000000000000000000000000dEaD'), 2_000_000n * 10n ** 18n);
assert.equal(els.card.hidden, false);
assert.ok(els.card.src.startsWith('data:image/svg+xml;base64,'));
for (const [id, s] of Object.entries(record.steps)) gas.push([id, Number(s.gasUsed)]);
console.log(JSON.stringify({ gas: Object.fromEntries(gas), estimate: els.estimate.textContent }, null, 1));
console.log('PASS: the delivery trial page went through all ' + total + ' steps on Anvil, with a reload half way.');
